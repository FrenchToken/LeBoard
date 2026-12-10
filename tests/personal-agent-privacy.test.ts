import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PersonalAgentRun, PersonalAgentSnapshot } from '../shared/personal-agents';
import { RoleProblemNote } from '../src/components/MainAgents';
import { I18nProvider } from '../src/i18n';
import { PrivacyProvider } from '../src/lib/privacy';
import { SHOW_PRIVATE_KEY } from '../src/lib/todayPage';
import { TodayPrivacyProvider } from '../src/lib/todayPrivacy';
import './private-patterns';

// Synthetic text only. The legacy status matches the existing browser privacy fixture.
function failedAgent(overrides: Record<string, unknown> = {}): PersonalAgentSnapshot {
  return {
    role: 'coach', enabled: true, mode: 'managed', status: 'idle', runs: [],
    lastRun: {
      id: 'synthetic-failed-run', status: 'failed',
      error: "Could not read the synthetic zephyr draft.", diagnostic: null, notice: null,
      ...overrides,
    },
  } as unknown as PersonalAgentSnapshot;
}

// The Board's one privacy choice (PR 54): read from this browser's storage, never for an observer (its cookie).
function render(agent: PersonalAgentSnapshot, clicked = false, observer = false): string {
  const stored = new Map<string, string>([[SHOW_PRIVATE_KEY, clicked ? '1' : '0']]);
  const g = globalThis as unknown as { window?: unknown; document?: unknown };
  const saved = { window: g.window, document: g.document };
  g.window = { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } } };
  g.document = { cookie: observer ? 'mb_observer=1' : '' };
  try {
    return renderToStaticMarkup(createElement(I18nProvider, null,
      createElement(PrivacyProvider, null, createElement(TodayPrivacyProvider, null, createElement(RoleProblemNote, { agent })))));
  } finally { g.window = saved.window; g.document = saved.document; }
}

test('a failed Coach detail is masked, revealed, hidden again, and never revealed to an observer', () => {
  const agent = failedAgent();
  for (const status of ['failed', 'resolved']) {
    const snapshot = failedAgent({ status, resolution: 'interrupted' });
    const hidden = render(snapshot);
    assert.match(hidden, /role-problem--danger/);
    assert.doesNotMatch(hidden, /zephyr|role-problem__detail/);
    assert.match(render(snapshot, true), /Could not read the synthetic zephyr draft\./);
  }
  assert.doesNotMatch(render(agent, false), /zephyr|role-problem__detail/);
  assert.doesNotMatch(render(agent, true, true), /zephyr|role-problem__detail/);
});

test('the shown failure uses the same notice or diagnostic that the privacy gate checks', () => {
  const notice = "Check the synthetic zephyr draft before retrying.";
  const diagnostic = "Could not open the synthetic zephyr file.";
  const cases: Partial<PersonalAgentRun>[] = [
    { notice: { message: notice, action: 'inspect', runId: 'synthetic-failed-run' },
      diagnostic: { lastErrorLine: diagnostic, exitCode: 1, signal: null, limitReached: null } },
    { diagnostic: { lastErrorLine: diagnostic, exitCode: 1, signal: null, limitReached: null } },
  ];
  for (const fields of cases) {
    const agent = failedAgent({ error: 'PERSONAL_NATIVE_FAILED', ...fields });
    assert.doesNotMatch(render(agent), /zephyr|role-problem__detail/);
    assert.ok(render(agent, true).includes(fields.notice?.message ?? diagnostic));
    assert.doesNotMatch(render(agent, true), /PERSONAL_NATIVE_FAILED/);
  }
});

test('failure codes stay readable and resolved withdrawals stay hidden', () => {
  for (const code of ['PERSONAL_NATIVE_FAILED', 'UNRECOGNIZED_CODE']) {
    const html = render(failedAgent({ error: code }), true);
    assert.match(html, /role-problem__detail/);
    assert.doesNotMatch(html, new RegExp(code));
    assert.match(html, /could not finish/);
  }
  for (const resolution of ['withdrawn', 'preempted', 'retry-recovered']) {
    assert.equal(render(failedAgent({ status: 'resolved', resolution, error: 'PERSONAL_TURN_WITHDRAWN' }), true), '');
  }
});
