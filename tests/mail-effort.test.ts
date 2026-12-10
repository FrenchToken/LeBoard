import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAIL_TRIAGE, MAIL_TRIAGE_TIMEOUT_MS, MailFilter, plainText, triagePrompt, askPrompt } from '../server/mail-filter';
import type { MailContent } from '../server/mail-store';
import { fakeClaudeMail, testService } from './mail-helpers';
import { attentionEn } from '../src/i18n/attention.en';
import { attentionFr } from '../src/i18n/attention.fr';

// 17 Nov, #334: Haiku 5.5 at effort max thinks until its output limit (the Reader timed out 25 times). Mail triage ran
// Haiku at max too. Synthetic mail only: no real mail, mail app, Keychain or data dir is read.
const mail = (body: string, style = ''): [MailContent, string] => [{ from: 'Sender <sender@example.org>', to: 'owner@example.org', subject: 'Synthetic subject', snippet: '', text: body, html: null }, style];

test('mail triage runs Haiku at effort medium; the setting is a code constant, so no stored value can keep max', async () => {
  assert.deepEqual(MAIL_TRIAGE, { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' });
  const { mail: service, dataDir } = testService('http://127.0.0.1:9');
  try {
    const folder = join(dataDir, 'fake'); mkdirSync(folder);
    const fake = fakeClaudeMail(folder), filter = new MailFilter(folder, fake.command);
    fake.reply('{"importance":"low","needsReply":false,"deadline":null,"summary":"A newsletter.","draft":null}');
    assert.ok(await filter.ask(triagePrompt(...mail('Weekly digest of build tips.'))));
    const [call] = fake.calls();
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'claude-haiku-5-5');
    assert.equal(call.args[call.args.indexOf('--effort') + 1], 'medium');
    // The Inbox → Mail panel names the effort it runs at.
    assert.equal((await service.accounts()).triage?.effort, 'medium');
    assert.equal(attentionEn.inbox.mail.effort.medium, 'medium effort'); assert.equal(attentionFr.inbox.mail.effort.medium, 'effort moyen');
  } finally { service.shutdown(); rmSync(dataDir, { recursive: true, force: true }); }
});

test('the 180 s call limit stays enough at medium: one call reads one bounded mail and writes one small verdict', () => {
  // The largest prompt the code can build: a 20,000-character body (plainText cuts the rest) and a 600-character style.
  const huge = 'A long paragraph about a release plan. '.repeat(2_000);
  assert.equal(plainText(mail(huge)[0]).length, 20_000);
  const triage = triagePrompt(...mail(huge, 's'.repeat(5_000)), { receivedAt: '2026-11-17T08:00:00Z', now: '2026-11-17T09:00:00Z' });
  const ask = askPrompt(mail(huge)[0], 'assistant', 'q'.repeat(5_000));
  for (const prompt of [triage, ask]) assert.ok(prompt.length < 25_000, `${prompt.length} characters`);
  // About 6,500 input tokens, a JSON verdict under 1,500 characters. On 17 Nov a Haiku medium Reader call with
  // about 58,000 input tokens and 4,300 output tokens took 17-18 s: the limit leaves a margin of more than 6 times.
  const measured = { inputTokens: 58_000, seconds: 18 };
  assert.ok(Math.ceil(triage.length / 4) < measured.inputTokens / 8);
  assert.ok(MAIL_TRIAGE_TIMEOUT_MS / 1000 > 6 * measured.seconds);
});
