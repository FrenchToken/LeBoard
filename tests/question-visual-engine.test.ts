import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AskSchema, inboxSpamProblem, QuestionSchema } from '../server/attention';
import { validateInboxCardQuality } from '../server/inbox-compiler';
import { boardTools } from '../scripts/board-tools.mjs';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import { inlineVisualPreview, scenesPerOption } from '../shared/question-preview';
import { formatAskerBadge } from '../src/lib/questionCard';
import { InlineFormattedText } from '../src/components/InlineFormattedText';
import { InboxVisualMatrix } from '../src/components/InboxVisualMatrix';

test('inline visualHtml and per-option previewHtml + metrics/pros/cons parse cleanly and normalize to CardPreview', () => {
  const doc = {
    schema: 'board.question/1' as const,
    format: 'choose' as const,
    purpose: 'decision' as const,
    importance: 'important' as const,
    subject: 'ui' as const,
    title: 'Compact vs split Inbox card layout?',
    ask: 'Which layout should we ship for Inbox decision cards?',
    comesFrom: 'Two-pane cards had dead space when agents skipped custom HTML.',
    standsNow: 'Right pane now supports live inline SVG/HTML and auto-visual matrix.',
    visualHtml: '<svg viewBox="0 0 400 120"><rect width="400" height="120" rx="8" fill="var(--surface-muted)"/></svg>',
    visualCaption: 'Baseline Inbox layout',
    visualHeight: 220,
    options: [
      {
        id: 'matrix',
        label: 'Auto Visual Matrix',
        consequence: 'Synthesizes side-by-side option cards automatically.',
        previewHtml: '<div style="padding:12px;color:var(--text)">Auto Visual Matrix preview</div>',
        metrics: [
          { label: 'Setup effort', value: '0 lines', delta: '-100%', tone: 'good' as const },
          { label: 'Scan time', value: '3 s', tone: 'good' as const },
        ],
        pros: ['Works on legacy cards with zero HTML', 'Zero layout shift on hover'],
        cons: ['Less bespoke than custom SVG'],
      },
      {
        id: 'keep',
        label: 'Keep today',
        consequence: 'Leaves right pane blank when no HTML is supplied.',
        previewHtml: '<div style="padding:12px;color:var(--text-3)">Blank right pane</div>',
        metrics: [{ label: 'Blank cards', value: '77%', tone: 'bad' as const }],
        cons: ['Dead empty pane on text-only cards'],
      },
    ],
    accepts: { text: true },
  };

  const parsed = QuestionSchema.parse(doc);
  assert.equal(parsed.visualCaption, 'Baseline Inbox layout');
  assert.equal(parsed.options?.[0]?.metrics?.[0]?.tone, 'good');

  // Recognized as having per-option scenes & visuals (even without legacy preview: { today, options }).
  assert.equal(scenesPerOption(parsed, true), true);
  assert.equal(validateInboxCardQuality(parsed).ok, true);

  const preview = inlineVisualPreview(parsed);
  assert.ok(preview, 'synthesizes CardPreview from visualHtml + option previewHtml');
  assert.match(preview.today.html ?? '', /<svg viewBox="0 0 400 120"/);
  assert.equal(preview.today.caption, 'Baseline Inbox layout');
  assert.equal(preview.today.height, 220);
  assert.match(preview.options.matrix?.html ?? '', /Auto Visual Matrix preview/);
  assert.match(preview.options.keep?.html ?? '', /Blank right pane/);

  // Per-option previewHtml alone (without card-level visualHtml) falls back to first option as baseline.
  const noBase = inlineVisualPreview({ options: parsed.options });
  assert.ok(noBase);
  assert.match(noBase.today.html ?? '', /Auto Visual Matrix preview/);
  assert.equal(Object.keys(noBase.options).length, 2);
});

test('board_ask_human schema exposes inline visual fields and ticketDocument accepts them', () => {
  const askTool = boardTools().find(t => t.name === 'board_ask_human');
  assert.ok(askTool);
  const props = askTool.inputSchema.properties as Record<string, { properties?: Record<string, unknown> }>;
  const docProps = props.document?.properties ?? {};
  for (const field of ['visualHtml', 'visualCaption', 'visualHeight', 'options', 'comesFrom', 'standsNow']) {
    assert.ok(field in docProps, `board_ask_human document schema missing ${field}`);
  }

  const built = ticketDocument({
    stakes: 'blocker',
    mode: 'design',
    subject: 'inbox',
    title: 'Inbox visual layout',
    goal: 'Eliminate dead right panes.',
    answerUse: 'Ships the chosen layout.',
    ask: 'Which visual engine mode should be default?',
    visualHtml: '<svg viewBox="0 0 200 80"></svg>',
    options: [
      {
        id: 'hybrid',
        label: 'Hybrid visual + matrix',
        previewHtml: '<div>Hybrid preview</div>',
        metrics: [{ label: 'Coverage', value: '100%', tone: 'good' }],
        pros: ['Rich visuals everywhere'],
      },
      { id: 'manual', label: 'Manual HTML only', cons: ['77% of cards stay text-only'] },
    ],
  });
  assert.equal(AskSchema.safeParse({ requestId: randomUUID(), document: built }).success, true);
  assert.equal(built.visualHtml, '<svg viewBox="0 0 200 80"></svg>');
});

test('inboxSpamProblem strictly rejects only broken or not-important noise cards while allowing valid rich and learning cards', () => {
  assert.equal(inboxSpamProblem({ requestId: randomUUID(), question: '   ' })?.code, 'EMPTY_QUESTION');
  assert.equal(
    inboxSpamProblem({
      requestId: randomUUID(),
      document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'X', ask: 'Pick one', accepts: { text: true } },
    })?.code,
    'EMPTY_CHOICES',
  );
  // Real noise pattern (like input:55f4bafe): importance: not-important + learning: low + purpose: decision.
  const noise = inboxSpamProblem({
    requestId: randomUUID(),
    document: {
      schema: 'board.question/1',
      format: 'choose',
      purpose: 'decision',
      importance: 'not-important',
      learning: 'low',
      title: 'Minor structure tweak',
      ask: 'Add optional link?',
      options: [{ id: 'a', label: 'Add' }, { id: 'b', label: 'Skip' }],
      accepts: { text: true },
    },
  });
  assert.equal(noise?.code, 'INBOX_NOISE_CARD');

  // Legitimate optional learning / practice cards are NOT rejected.
  assert.equal(
    inboxSpamProblem({
      requestId: randomUUID(),
      document: {
        schema: 'board.question/1',
        format: 'open',
        purpose: 'practice',
        importance: 'not-important',
        learning: 'high',
        title: 'Predict KV-cache memory',
        ask: 'What happens to KV-cache size at 128k context?',
        accepts: { text: true },
      },
    }),
    null,
  );

  // Important decision cards pass cleanly.
  assert.equal(
    inboxSpamProblem({
      requestId: randomUUID(),
      document: {
        schema: 'board.question/1',
        format: 'choose',
        purpose: 'decision',
        importance: 'important',
        title: 'Choose isolation model',
        ask: 'Which tenant isolation strategy should we adopt?',
        options: [{ id: 'a', label: 'Per-tenant SQLite' }, { id: 'b', label: 'Shared DB + RLS' }],
        accepts: { text: true },
      },
    }),
    null,
  );
});

test('formatAskerBadge maps raw provider UUIDs cleanly to role + provider badges', () => {
  const tutorGemini = formatAskerBadge(
    { asker: { sessionId: 'gemini:97a66201-8284-4981-b95a-210c6bcf5812', attribution: 'confirmed-transcript', role: 'tutor' } },
    null,
    null,
    'Tutor',
  );
  assert.equal(tutorGemini.label, 'Tutor · Gemini');
  assert.equal(tutorGemini.provider, 'gemini');
  assert.doesNotMatch(tutorGemini.label, /97a66201/);

  const rawGemini = formatAskerBadge(
    { asker: { sessionId: 'gemini:97a66201-8284-4981-b95a-210c6bcf5812', attribution: 'connection' } },
    null,
    'gemini:97a66201-8284-4981-b95a-210c6bcf5812',
  );
  assert.equal(rawGemini.label, 'Gemini');

  const rawClaude = formatAskerBadge(
    { asker: { sessionId: 'claude:11111111-2222-3333-4444-555555555555', attribution: 'connection' } },
    null,
    null,
  );
  assert.equal(rawClaude.label, 'Claude');

  const rawCodex = formatAskerBadge(
    { asker: { sessionId: 'codex:11111111-2222-3333-4444-555555555555', attribution: 'connection' } },
    null,
    null,
  );
  assert.equal(rawCodex.label, 'Codex');
});

test('InlineFormattedText renders backticks as code pills and arrows as →; InboxVisualMatrix renders auto-visual comparison', () => {
  const titleHtml = renderToStaticMarkup(
    createElement(InlineFormattedText, {
      text: 'Add the 6-step `Follow CS329Z: Engineering AI Agents` path (L1 -> Field Guide -> QCM)?',
    }),
  );
  assert.match(titleHtml, /<code class="inbox-inline-code">Follow CS329Z: Engineering AI Agents<\/code>/);
  assert.match(titleHtml, /L1 → Field Guide → QCM/);
  assert.doesNotMatch(titleHtml, /`/);

  const matrixHtml = renderToStaticMarkup(
    createElement(InboxVisualMatrix, {
      words: false,
      comesFrom: 'CS329Z Field Guide published today.',
      standsNow: '30 claims filed; Learn path waits for your yes.',
      selectedId: 'add',
      hoveredId: null,
      options: [
        {
          id: 'add',
          label: 'Add CS329Z path',
          consequence: 'Writes `tutor/library/paths/cs329z.json` and registers it in Learn.',
          metrics: [{ label: 'Steps', value: '6', tone: 'good' }],
          pros: ['Guided sequence in Learn'],
        },
        {
          id: 'links',
          label: 'Keep as links only',
          consequence: 'Keeps pages linked without a dedicated path.',
          cons: ['No progress tracking'],
        },
      ],
    }),
  );
  assert.match(matrixHtml, /Why now/);
  assert.match(matrixHtml, /Current state/);
  assert.match(matrixHtml, /Options at a glance/);
  assert.match(matrixHtml, /is-selected/);
  assert.match(matrixHtml, /Selected/);
  assert.match(matrixHtml, /<code class="inbox-inline-code">tutor\/library\/paths\/cs329z\.json<\/code>/);
  assert.match(matrixHtml, /Guided sequence in Learn/);
  assert.match(matrixHtml, /No progress tracking/);
});
