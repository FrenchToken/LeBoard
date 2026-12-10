import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import type { Bench } from '../chat-bench/server';
import { startArtifactContent } from '../../server/artifact-content';
import { DOMAINS, domainLabel } from '../../shared/artifact-library';

/** Synthetic library checks. No real Board, credentials, sessions or jobs. */
export interface Checks { bench: Bench; page: Page; check: (name: string, ok: boolean, detail?: string) => void; shot: (name: string) => Promise<unknown>; caller: { sessionId: string; parent: string; toolUseId: string; attribution: 'confirmed-transcript' }; home: string }

export async function artifactChecks({ bench, page, check, shot, caller }: Checks) {
  const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
  const child = bench.chat(`library-child-${randomUUID()}`, 'Library worker', 4);
  const lead = { provider: 'claude' as const, sessionId: caller.sessionId, label: 'Library lead' };
  const publish = (id: string, title: string, extra: Record<string, unknown> = {}, worker = false) => {
    const receipt = bench.service.pages.publish({ id, title, html: `<!doctype html><html><body><h1>${title}</h1><p>A synthetic library page.</p></body></html>`, project: 'atlas', purpose: 'explain', origin: 'work', topics: ['sandbox'], ...extra } as never,
      { provider: 'claude', sessionId: worker ? child.nativeId : caller.parent, path: null });
    bench.service.catalogueFacts.merge(`page:${id}`, { lead, source: 'publish' });
    return receipt;
  };
  publish('library-shared-page', 'One synthetic sandbox', { purpose: 'teach', topics: ['sandbox', 'k8s'] }, true);
  publish('library-work-page', 'A synthetic rollout', {}, false);
  publish('library-resource-page', 'An external synthetic video', { project: 'none', origin: 'external', topics: ['inference'] });
  publish('library-system-page', 'The synthetic learning system', { project: 'learning-system', topics: ['learnsys'] });
  publish('library-untagged-page', 'An untagged synthetic page', { topics: [] });
  publish('library-masked-page', 'Synthetic private sample', { project: 'career' });
  bench.service.pages.markRead('library-work-page', 1);
  bench.service.pageNotes.create('library-shared-page', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'A synthetic kept comment.' }, { kind: 'owner' });
  const card = bench.service.attention.ask({ ...caller, toolUseId: `toolu_${randomUUID()}` }, { requestId: randomUUID(), question: 'A synthetic choice: /artifacts/library-work-page' } as never);
  const sharedLink = () => page.locator('.alibrary__rows [data-key="page:library-shared-page"] .alibrary__title');
  const tab = (lens: string) => page.locator(`[role="tab"][data-lens="${lens}"]`).first();
  const chip = (kind: string, id: string) => page.locator(`.alibrary__${kind === 'topic' ? 'topics' : 'scopes'} [data-${kind}="${id}"]`).first();
  const clear = async () => { const button = page.getByRole('button', { name: /^Clear filters?$/ }); if (await button.count()) await button.first().click(); };
  const filter = () => page.getByRole('button', { name: 'Filter', exact: true });
  const option = (label: string) => page.getByRole('dialog').getByRole('button', { name: new RegExp(`^(?:✓ )?${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\d+$`) });
  const privateAbsent = async () => !await page.locator('.alibrary__rows [data-key="page:library-masked-page"]').count();
  try {
    for (const theme of ['dark', 'light'] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      // #443: the lenses, axes and filters below live in the Library's Table view; the tree has its own e2e (library-tree.ts).
      bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:library:display': JSON.stringify({ v: 3, mode: 'table' }) } });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`${bench.base}/bibliotheque`);
      await page.evaluate(theme => { localStorage.removeItem('master-board:artifacts:library'); localStorage.setItem('master-board.theme', theme); document.documentElement.dataset.theme = theme; }, theme);
      await page.reload();
      await sharedLink().waitFor();
      check(`${theme}: default has four lenses and masks private pages`, await page.getByRole('tablist', { name: 'Library lenses' }).getByRole('tab').count() === 4 && await privateAbsent());
      check(`${theme}: open cards alone make Needs you`, await page.locator('.alibrary__rows [data-key="page:library-work-page"] .library-table__tags .library-table__need').count() === 1);
      // The outbox loads after the list: wait for it once, then check both places. A missing bar still fails the check.
      await page.locator('.note-outbox__open').first().waitFor({ timeout: 10_000 }).catch(() => undefined);
      check(`${theme}: note outbox bar and row count remain available`, await page.locator('.note-outbox__open').count() > 0 && await page.locator('.alibrary__rows [data-key="page:library-shared-page"] .note-outbox__row-count').count() === 1);
      await shot(`artifacts-library-default-wide-${theme}`);

      await tab('learning').click();
      check(`${theme}: all eight radar axes stay visible`, (await page.locator('.alibrary__scopes [data-domain]').count()) >= 8);
      for (const domain of DOMAINS) check(`${theme}: axis ${domain.id} exists`, await chip('domain', domain.id).count() === 1);
      await chip('domain', 'post-training').click();
      check(`${theme}: an empty axis shows the next step`, await page.locator('.alibrary__empty').textContent().then(text => Boolean(text?.includes('publish your first page'))) && /0$/.test((await chip('domain', 'post-training').textContent()) ?? ''));
      await chip('domain', 'harness').click();
      await sharedLink().waitFor();
      await shot(`artifacts-library-learning-harness-wide-${theme}`);
      await chip('topic', 'sandbox').click();
      const learningAddress = await sharedLink().getAttribute('href');
      await shot(`artifacts-library-learning-sandbox-wide-${theme}`);
      await tab('work').click();
      // A sole project is selected automatically when the shared topic is retained.
      if (await chip('project', 'atlas').getAttribute('aria-pressed') !== 'true') await chip('project', 'atlas').click();
      check(`${theme}: Work and Learning reach one address`, await sharedLink().getAttribute('href') === learningAddress);
      await shot(`artifacts-library-work-atlas-sandbox-wide-${theme}`);
      await sharedLink().click();
      await page.getByRole('navigation', { name: 'This page is in' }).waitFor();
      check(`${theme}: reader lists both places`, await page.getByRole('button', { name: 'Work › atlas › Sandbox', exact: true }).count() === 1 && await page.getByRole('button', { name: 'Learning › Harness › Sandbox', exact: true }).count() === 1);
      await shot(`artifacts-library-reader-places-wide-${theme}`);
      await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
      await tab('all').click(); await clear();
      await filter().click();
      await option('Library lead').click();
      await shot(`artifacts-library-filter-team-wide-${theme}`);
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      check(`${theme}: Created by includes the sub-agent`, await sharedLink().count() === 1 && await page.locator('.alibrary__tokens').textContent().then(text => text?.includes('and its team')) === true);
      await shot(`artifacts-library-created-by-wide-${theme}`);
      await page.reload();
      await page.locator('.alibrary__tokens').waitFor();
      check(`${theme}: saved creator can be removed once`, await page.getByRole('button', { name: /^Remove Created by:/ }).count() === 1);
      await page.getByRole('button', { name: /^Remove Created by:/ }).click();
      await page.getByRole('button', { name: /^Remove Created by:/ }).waitFor({ state: 'hidden' });
      check(`${theme}: removal clears the token`, await page.getByRole('button', { name: /^Remove Created by:/ }).count() === 0);
      await filter().click();
      await option('PR explainer').click();
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      check(`${theme}: PR explainer is a Type token`, await page.locator('.alibrary__tokens').textContent().then(text => text?.includes('Type: PR explainer')) === true);
      await clear();

      await page.setViewportSize({ width: 390, height: 812 });
      await shot(`artifacts-library-default-phone-${theme}`);
      await tab('learning').click();
      await page.locator('.alibrary__crumb').click();
      await option(domainLabel('harness')).click();
      await option('Sandbox').click();
      await shot(`artifacts-library-scope-sheet-phone-${theme}`);
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await sharedLink().waitFor();
      await shot(`artifacts-library-learning-phone-${theme}`);
      await tab('work').click();
      await page.locator('.alibrary__crumb').click();
      if (await option('atlas').getAttribute('aria-pressed') !== 'true') await option('atlas').click();
      if (await option('Sandbox').getAttribute('aria-pressed') !== 'true') await option('Sandbox').click();
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      check(`${theme}: phone paths keep one address`, await sharedLink().getAttribute('href') === learningAddress);
      await shot(`artifacts-library-work-phone-${theme}`);
      await tab('learning').click();
      await filter().click();
      await option('Library lead').click();
      await shot(`artifacts-library-filter-phone-${theme}`);
      await page.keyboard.press('Escape');
      await sharedLink().click();
      await page.getByRole('navigation', { name: 'This page is in' }).waitFor();
      await shot(`artifacts-library-reader-phone-${theme}`);
      check(`${theme}: the phone page fits`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      check(`${theme}: private rows remain absent`, await privateAbsent());
      await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
    }
  } finally {
    bench.service.attention.close(card.id, card.revision, card.contentHash);
    await content.close();
  }
}
