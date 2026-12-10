import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { seedDemoWorkBrief } from '../../server/work-brief-demo';
import { workDate } from '../../server/work-brief-source';
import { Bench } from '../chat-bench/server';

/*
 * "Yesterday in words" privacy (Sol, PR 202). A private word can reach a words row three ways: the topic title,
 * one of its words, or a linked conversation. Each way is checked masked by default and in observer mode (6 cases).
 * Observer mode ignores a remembered "Show private". His own "Show private" shows the rows again.
 * Synthetic data only, on a throwaway Board; no model, no job. The built-in private word "zephyr" marks the rows.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-brief-terms-privacy.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Run under scripts/chat-bench/run.ts.');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(process.env.CHAT_BENCH_DIST!);
seedDemoWorkBrief(bench.service.workBrief);
const edition = bench.service.workBrief.get(workDate())!;
const [one, two] = edition.sessions.map(session => session.id);
edition.sessions.push({ ...edition.sessions[1], id: 'demo:private', nativeId: '11111111-1111-4111-8111-000000000003', title: "zephyr sync" });
const text = (en: string) => ({ en, fr: en });
const topic = (id: string, title: string, sessionIds: string[], terms: { term: string; sessionIds: string[] }[]) => ({
  ...edition.topics[0], id, title: text(title), sessionIds, githubIds: [], resumeSessionId: null,
  terms: terms.map(term => ({ ...term, kind: 'concept' as const, weight: 3 })),
});
const cases = {
  title: topic('by-title', "zephyr launch review", [one], [{ term: 'title-row-word', sessionIds: [one] }]),
  word: topic('by-word', 'Plan the release notes', [one], [{ term: "zephyr memo", sessionIds: [one] }, { term: 'word-row-word', sessionIds: [one] }]),
  session: topic('by-session', 'Tidy the settings page', [two], [{ term: 'session-row-word', sessionIds: ['demo:private'] }]),
};
const neutral = topic('neutral', 'Finish the notification review', [one, two], [{ term: 'compaction', sessionIds: [one, two] }]);
edition.topics = [neutral, ...Object.values(cases)];
edition.priorityTopicIds = edition.topics.map(item => item.id);
bench.service.workBrief.save(edition);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
let checks = 0;
try {
  for (const mode of ['masked', 'observer', 'shown'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    // A remembered "Show private" must not reach an observer.
    await context.addInitScript(({ show }) => {
      localStorage.setItem('master-board.locale', 'en');
      localStorage.setItem('mb.showPrivate', show ? '1' : '0'); // #478: nothing stored now shows; Hide is stored
    }, { show: mode !== 'masked' });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base + '/reprise' + (mode === 'observer' ? '?observer=1' : ''));
    const words = page.getByRole('region', { name: 'Yesterday in words' });
    await words.getByRole('button', { name: 'compaction', exact: true }).waitFor();
    const html = async () => (await words.evaluate(node => node.outerHTML)).toLowerCase();
    if (mode === 'shown') {
      for (const word of ['title-row-word', 'word-row-word', 'session-row-word']) {
        assert.equal(await words.getByRole('button', { name: word, exact: true }).count(), 1, `shown: ${word}`); checks++;
      }
      await words.getByRole('button', { name: 'session-row-word', exact: true }).click();
      assert.equal(await words.getByRole('list', { name: 'Sessions for session-row-word' }).getByRole('link', { name: "zephyr sync" }).count(), 1); checks++;
    } else {
      for (const [carrier, row] of Object.entries(cases)) {
        // The whole row goes: its title, every word (even neutral ones) and every link.
        const content = await html();
        assert.ok(!content.includes("zephyr"), `${mode}/${carrier}: no private text`);
        assert.ok(!content.includes(row.terms.at(-1)!.term), `${mode}/${carrier}: its neutral word is masked too`);
        assert.ok(!content.includes(row.id), `${mode}/${carrier}: no identifier`);
        checks++;
      }
      assert.equal(await words.locator('.private-group').count(), 1, `${mode}: one summary for the three masked rows`); checks++;
      assert.equal(await words.getByRole('button', { name: 'compaction', exact: true }).count(), 1, `${mode}: the neutral row stays`); checks++;
      if (mode === 'observer') { assert.equal(await words.locator('.private-group button').count(), 0, 'observer: no reveal control'); checks++; }
    }
    await context.close();
  }
  assert.deepEqual(errors, []); checks++;
  console.error(`Work recall words privacy: ${checks} checks passed (6 masked cases).`);
} finally { await browser.close(); await bench.stop(); }
