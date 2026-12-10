import { randomUUID } from 'node:crypto';
import type { Ticket } from '../../shared/contracts';
import type { Checks } from './artifacts';

/** Current screen contracts, with synthetic records and the existing bench's isolated API. */
export async function screenChecks({ bench, page, check, shot, caller }: Checks) {
  const ticket: Ticket = {
    id: 'github:example/sample#1', title: 'Review the synthetic build', number: 1,
    body: 'A synthetic work item.', status: 'To do', source: 'github', repository: 'example/sample',
    externalId: null, url: null, labels: [], assignees: [], updatedAt: new Date().toISOString(),
    threadIds: [], issueState: 'open', projects: [{ projectId: 'sample', itemId: 'sample:1', status: 'To do' }],
  };
  const previousGet = bench.service.github.get, previousView = bench.service.github.forView;
  bench.service.github.get = bench.service.github.forView = async () => ({
    project: { title: 'Sample workspace', repository: 'example/sample', url: null },
    projects: [{ id: 'sample', title: 'Sample workspace', number: 1, url: '', statuses: ['To do', 'In progress', 'Done'], available: true }],
    tickets: [ticket], statuses: ['To do', 'In progress', 'Done'], fetchedAt: new Date().toISOString(), stale: false,
  });
  const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic plan\n\n- [ ] Check the sample layout' });
  const request = bench.service.attention.ask({ ...caller, toolUseId: `toolu_${randomUUID()}` }, {
    requestId: randomUUID(), question: 'Review the synthetic screen layout',
  });
  try {
    for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
      bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'card' } });
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 900 });
      for (const [name, path, surface] of [
        ['today', '/', '[data-day-list]'],
        ['work', '/tickets?vue=board', '.work-card'],
        ['inbox', `/inbox/${encodeURIComponent(request.id)}`, '.inbox-card-pane .qform'],
        ['library', '/bibliotheque', '.alibrary__rows'],
        ['notes', `/notes/${note.id}`, '.notes-editor__title'],
      ]) {
        await page.goto(bench.base + path);
        await page.locator(surface).first().waitFor();
        check(`${name} renders at ${width}px in ${theme}`, await page.locator(surface).first().isVisible());
        check(`${name} fits at ${width}px in ${theme}`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        check(`${name} uses the ${theme} theme`, await page.locator('html').getAttribute('data-theme') === theme);
        await shot(`screens-${name}-${width}-${theme}`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${bench.base}/tickets?vue=board`);
    await page.locator('.work-card__title', { hasText: ticket.title }).waitFor();
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    // The List is Work's compact rows since #209 (no cards).
    await page.locator('.wl .wl-row__title', { hasText: ticket.title }).waitFor();
    check('Work keeps the same ticket when changing views', await page.locator('.wl .wl-row__title', { hasText: ticket.title }).count() === 1);
    await page.goto(`${bench.base}/notes/${note.id}`);
    const title = page.locator('.notes-editor__title');
    await title.fill('Updated synthetic plan');
    await page.getByRole('checkbox', { name: 'Check the sample layout', exact: true }).check();
    await page.locator('[data-nav-page="tickets"] a').click();
    await page.waitForURL('**/tickets');
    check('Notes saves the edited title and task through navigation', bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text === 'Updated synthetic plan\n\n- [x] Check the sample layout');
    await page.goto(`${bench.base}/notes/${note.id}`);
    check('Notes restores its title and checked task after reload', await title.inputValue() === 'Updated synthetic plan' && await page.getByRole('checkbox', { name: 'Check the sample layout', exact: true }).isChecked());
  } finally {
    bench.service.github.get = previousGet;
    bench.service.github.forView = previousView;
    bench.service.attention.close(request.id, request.revision, request.contentHash);
  }
}
