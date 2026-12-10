import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { WorkTopic } from '../shared/work-brief';
import { MorePagesStore } from '../server/more-pages';
import { AWAY_GAP_MS, PresenceStore } from '../server/while-away';
import { cleanRecallTopics, isNoiseTopicTitle, isSystemPromptText } from '../src/lib/todayRecallFilter';
import { parseRoute, paths } from '../src/router';

function makeTopic(over: Partial<WorkTopic> & { id: string }): WorkTopic {
  return {
    title: { en: over.id, fr: over.id },
    summary: { en: '', fr: '' },
    outcomes: [],
    decisions: [],
    nextStep: { en: '', fr: '' },
    sessionIds: [],
    githubIds: [],
    resumeSessionId: null,
    ...over,
  };
}

test('isSystemPromptText detects raw French and English background agent prompts', () => {
  assert.equal(
    isSystemPromptText("Tu es le consolidateur de la mémoire personnelle d'Owner (`~/memory`). Tu tournes en arrière-plan, sans utilisateur."),
    true,
  );
  assert.equal(
    isSystemPromptText("78 sessions on memory. Latest: Tu es le consolidateur de la mémoire personnelle d'Owner."),
    true,
  );
  assert.equal(isSystemPromptText('You are a helpful research assistant.'), true);
  assert.equal(isSystemPromptText('You have just started. Your assignment is...'), true);
  assert.equal(isSystemPromptText('GPT Sol · Live Test & UX Audit of HoloTab'), false);
  assert.equal(isSystemPromptText('La Régie · native open controls'), false);
});

test('isNoiseTopicTitle filters scratch and temporary directory slugs', () => {
  assert.equal(isNoiseTopicTitle('scratch-2026-11-07-000edf'), true);
  assert.equal(isNoiseTopicTitle('tmp-audit-run'), true);
  assert.equal(isNoiseTopicTitle('mb-wt-today'), true);
  assert.equal(isNoiseTopicTitle('learning'), false);
  assert.equal(isNoiseTopicTitle('La Régie'), false);
});

test('cleanRecallTopics drops raw system-prompt and scratch topics while keeping human work topics', () => {
  const topics: WorkTopic[] = [
    makeTopic({
      id: 'memory-1',
      title: { en: 'memory', fr: 'memory' },
      summary: {
        en: "78 sessions on memory. Latest: Tu es le consolidateur de la mémoire personnelle d'Owner.",
        fr: "78 sessions sur memory. Dernier sujet : Tu es le consolidateur de la mémoire personnelle d'Owner.",
      },
      outcomes: [
        {
          en: "Tu es le consolidateur de la mémoire personnelle d'Owner (`~/memory`). Tu tournes en arrière-plan, sans utilisateur.",
          fr: "Tu es le consolidateur de la mémoire personnelle d'Owner (`~/memory`). Tu tournes en arrière-plan, sans utilisateur.",
        },
      ],
    }),
    makeTopic({
      id: 'scratch-1',
      title: { en: 'scratch-2026-11-07-000edf', fr: 'scratch-2026-11-07-000edf' },
      outcomes: [{ en: 'revocation', fr: 'revocation' }],
    }),
    makeTopic({
      id: 'tutor-2',
      title: { en: 'tutor', fr: 'tutor' },
      outcomes: [{ en: 'GPT Sol · Live Test & UX Audit of HoloTab', fr: 'GPT Sol · Live Test & UX Audit of HoloTab' }],
    }),
    makeTopic({
      id: 'learning-4',
      title: { en: 'learning', fr: 'learning' },
      outcomes: [
        { en: 'Page · Pourquoi Holo4-27B échoue sur AutomationBench', fr: 'Page · Pourquoi Holo4-27B échoue sur AutomationBench' },
      ],
    }),
  ];

  const cleaned = cleanRecallTopics(topics, 'en');
  assert.deepEqual(
    cleaned.map((c) => c.topic.id),
    ['tutor-2', 'learning-4'],
  );
  assert.equal(cleaned[0].title, 'tutor');
  assert.equal(cleaned[0].subtitle, 'GPT Sol · Live Test & UX Audit of HoloTab');
});

test('PresenceStore tracks lastActiveAt and rolls previousSessionEndAt only when gap >= 20 min', () => {
  const db = new DatabaseSync(':memory:');
  const store = new PresenceStore(db);

  const t0 = new Date('2026-12-07T09:00:00.000Z');
  const r0 = store.heartbeat(t0);
  assert.equal(r0.lastActiveAt, t0.toISOString());
  assert.equal(r0.previousSessionEndAt, null);
  assert.equal(r0.sessionRolledOver, false);

  // 10 minutes later: same session, previousSessionEndAt stays null
  const t1 = new Date(t0.getTime() + 10 * 60_000);
  const r1 = store.heartbeat(t1);
  assert.equal(r1.lastActiveAt, t1.toISOString());
  assert.equal(r1.previousSessionEndAt, null);
  assert.equal(r1.sessionRolledOver, false);

  // 25 minutes later (>= AWAY_GAP_MS): rolls previousSessionEndAt to t1
  const t2 = new Date(t1.getTime() + AWAY_GAP_MS + 5 * 60_000);
  const r2 = store.heartbeat(t2);
  assert.equal(r2.lastActiveAt, t2.toISOString());
  assert.equal(r2.previousSessionEndAt, t1.toISOString());
  assert.equal(r2.sessionRolledOver, true);

  // 5 minutes later: keeps previousSessionEndAt = t1
  const t3 = new Date(t2.getTime() + 5 * 60_000);
  const r3 = store.heartbeat(t3);
  assert.equal(r3.previousSessionEndAt, t1.toISOString());
  assert.equal(r3.sessionRolledOver, false);
});

test('MorePagesStore supports unlimited custom pages with CRUD, reorder, and safe URL sanitization', () => {
  const db = new DatabaseSync(':memory:');
  const store = new MorePagesStore(db);

  const p1 = store.create({ title: 'Research Queue', kind: 'note', body: 'Read CS329Z papers' });
  const p2 = store.create({ title: 'Mon profil', kind: 'board', url: 'bibliotheque/mon-profil' });
  const p3 = store.create({ title: 'Unsafe Link', kind: 'link', url: 'javascript:alert(1)' });

  assert.equal(p2.url, '/bibliotheque/mon-profil');
  assert.equal(p3.url, null);
  assert.deepEqual(
    store.list().map((p) => p.title),
    ['Research Queue', 'Mon profil', 'Unsafe Link'],
  );

  const updated = store.update(p1.id, { title: 'AI Reading List', body: 'Updated body' });
  assert.equal(updated?.title, 'AI Reading List');
  assert.equal(updated?.body, 'Updated body');

  const reordered = store.reorder([p2.id, p1.id, p3.id]);
  assert.deepEqual(
    reordered.map((p) => p.id),
    [p2.id, p1.id, p3.id],
  );

  assert.equal(store.remove(p3.id), true);
  assert.equal(store.list().length, 2);
});

test('Router parses /more, /more/:tab, and /plus cleanly', () => {
  assert.deepEqual(parseRoute('/more'), { view: 'more', tab: null });
  assert.deepEqual(parseRoute('/more/away'), { view: 'more', tab: 'away' });
  assert.deepEqual(parseRoute('/plus'), { view: 'more', tab: null });
  assert.equal(paths.more(), '/more');
  assert.equal(paths.more('away'), '/more/away');
});
