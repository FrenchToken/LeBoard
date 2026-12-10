import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarEvent } from '../shared/calendar';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';
import { I18nProvider } from '../src/i18n';
import { AskCreator, ItemContext, askAbout } from '../src/components/CalendarItemContext';
import { EventLabel } from '../src/components/CalendarEventLabel';
import { askBlock, askRole, dayNotices, itemLink, noticeText, withoutDuplicateCopies } from '../src/lib/calendarItem';
import { DayTimeline } from '../src/components/TodayDay';
import type { CalendarSnapshot } from '../shared/calendar';
import { calendarFr } from '../src/i18n/calendar.fr';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';
import { roleDraft, setRoleDraft } from '../src/lib/personalAgents';
import { calendarEn } from '../src/i18n/calendar.en';

// Invented values; no real Coach file content.
const coachItem = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'coach:synthetic', calendarId: 'coach', source: 'coach', createdBy: 'coach', title: 'Decide on the synthetic step',
  start: '2026-10-30T10:00:00+01:00', end: '2026-10-30T10:30:00+01:00', allDay: false, due: null, type: null, state: 'planned', sourceState: 'open',
  provenance: { sourceId: 's', label: 'Synthetic source line, checked 29/10', observedAt: '2026-10-29T12:00:00Z', conversationId: null, messageId: null, commandId: null },
  link: "https://zephyr/synthetic/role", detail: 'First line of context.\nSecond line, kept.', revision: 'r', editableBy: ['owner'], editableFields: ['state'],
  reminders: [], externalLink: null, ...over,
});
const render = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, null, node));

test('Calendar and Today hide only an exact enabled EventKit copy of the original provider occurrence', () => {
  const link: NonNullable<CalendarEvent['externalLink']> = { externalIdentifier: 'synthetic-series', eventIdentifier: 'native', occurrenceStart: '2026-11-06T14:00:00+01:00', state: 'linked', calendarId: 'g' };
  const direct = coachItem({ id: 'g', source: 'google', calendarId: 'g', externalLink: link });
  const copy = coachItem({ id: 'mac', source: 'eventkit', calendarId: 'mac', externalLink: { ...link, occurrenceStart: '2026-11-06T13:00:00Z' } });
  const nextOccurrence = { ...copy, id: 'next', externalLink: { ...link, occurrenceStart: '2026-11-07T13:00:00Z' } };
  const titleMatch = { ...copy, id: 'other', externalLink: { ...link, externalIdentifier: 'another-series' } };
  const settings = [{ id: 'g', enabled: true }, { id: 'mac', enabled: true }];
  assert.deepEqual(withoutDuplicateCopies([direct, copy, nextOccurrence, titleMatch], settings).map(e => e.id), ['g', 'next', 'other']);
  assert.equal(withoutDuplicateCopies([direct, copy], [{ ...settings[0], enabled: false }, settings[1]]).length, 2);
  const allDay = { ...direct, allDay: true, start: '2026-11-08', end: '2026-11-09', externalLink: { ...link, occurrenceStart: '2026-11-06', occurrenceDate: '2026-11-06' } };
  const allDayCopy = { ...copy, allDay: true, start: '2026-11-08', end: '2026-11-09', externalLink: { ...link, occurrenceStart: '2026-11-05T23:00:00Z', occurrenceDate: '2026-11-06' } };
  assert.equal(withoutDuplicateCopies([allDay, allDayCopy], settings).length, 1, 'civil original identity survives a moved all-day exception');
  const { occurrenceDate: _day, ...oldLink } = allDayCopy.externalLink;
  assert.equal(withoutDuplicateCopies([allDay, { ...allDayCopy, externalLink: oldLink }], settings).length, 2, 'old UTC-only cache is ambiguous');
});

test('the panel context shows the detail with its line breaks, the link by host, the source and the creator', () => {
  const html = render(createElement(ItemContext, { event: coachItem() }));
  assert.ok(html.includes('First line of context.\nSecond line, kept.'));
  assert.ok(html.includes("href=\"https://zephyr/synthetic/role\"") && html.includes('target="_blank"'));
  assert.ok(html.includes(">zephyr"));
  assert.ok(html.includes('Synthetic source line, checked 29/10'));
  assert.match(html, /cal-panel__line">(Created by|Créé par) Coach</);
  assert.ok(!html.includes('only its state changes here'));
  const board = render(createElement(ItemContext, { event: coachItem({ link: '/artifacts/synthetic' }) }));
  assert.ok(board.includes('href="/artifacts/synthetic"') && !board.includes('target="_blank"'));
});

test('links: a Board path stays in the app, other links are named by their host', () => {
  assert.deepEqual(itemLink('/today'), { href: '/today', internal: true, label: '/today' });
  assert.equal(itemLink("https://zephyr/a?b=1")?.label, "zephyr");
  assert.equal(itemLink(null), null);
});

test('only the Coach source maps to a creator chat; its block reasons are explicit', () => {
  assert.equal(askRole(coachItem()), 'coach');
  assert.equal(askRole(coachItem({ source: 'board' })), null);
  assert.equal(askRole(coachItem({ createdBy: undefined })), null);
  const agent = { role: 'coach', status: 'idle', enabled: true } as unknown as PersonalAgentSnapshot;
  assert.equal(askBlock(null, false, 'coach'), null);
  assert.equal(askBlock(null, true, 'coach'), 'unreachable');
  assert.equal(askBlock([], false, 'coach'), 'missing');
  assert.equal(askBlock([agent], false, 'coach'), null);
  assert.equal(askBlock([{ ...agent, status: 'unavailable' } as PersonalAgentSnapshot], false, 'coach'), 'unavailable');
  assert.equal(askBlock([{ ...agent, status: 'disabled', enabled: false } as PersonalAgentSnapshot], false, 'coach'), 'disabled');
  // The real Coach: manual mode, automatic runs off. Your message starts it, so the button stays enabled.
  assert.equal(askBlock([{ ...agent, mode: 'manual', status: 'manual', enabled: false } as unknown as PersonalAgentSnapshot], false, 'coach'), null);
  for (const status of ['running', 'uncertain', 'idle']) assert.equal(askBlock([{ ...agent, status } as PersonalAgentSnapshot], false, 'coach'), null);
  const html = render(createElement(AskCreator, { event: coachItem(), when: 'Friday 30 October, 10:00 – 10:30' }));
  assert.match(html, /<button[^>]*>.*(Ask the|Demander au) Coach<\/button>/);
  assert.ok(!html.includes('disabled'));
  assert.equal(render(createElement(AskCreator, { event: coachItem({ source: 'board' }), when: 'x' })), '');
});

test('asking the Coach prefills its composer and sends nothing', () => {
  const calls: string[] = [], pushed: string[] = [];
  const realFetch = globalThis.fetch, g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g, realWindow = g.window;
  globalThis.fetch = (async (input: unknown) => { calls.push(String(input)); throw Error('no network in this test'); }) as typeof fetch;
  g.window = { location: { pathname: '/calendar/week', search: '', hash: '' }, history: { pushState: (_: unknown, __: string, to: string) => pushed.push(to), replaceState() {} }, dispatchEvent: () => true };
  try {
    setRoleDraft('coach', '');
    const text = calendarEn.askDraft('Decide on the synthetic step', 'Friday 30 October, 10:00 – 10:30');
    assert.equal(text, 'About "Decide on the synthetic step" (Friday 30 October, 10:00 – 10:30): ');
    askAbout('coach', text);
    assert.equal(roleDraft('coach'), text);
    assert.deepEqual(calls, []);
    assert.equal(pushed.length, 1);
    // A draft already typed is kept, never overwritten.
    setRoleDraft('coach', 'My own words');
    askAbout('coach', text);
    assert.equal(roleDraft('coach'), 'My own words');
  } finally {
    globalThis.fetch = realFetch; setRoleDraft('coach', '');
    if (hadWindow) g.window = realWindow; else delete g.window;
  }
});

test('a 30-minute block shows its title first, then its start; an hour-long block shows the title, then the range', () => {
  const short = renderToStaticMarkup(createElement(EventLabel, { title: "Update the synthetic zephyr", start: '10:00', end: '10:30', durationMs: 30 * 60_000 }));
  assert.match(short, /cal-ev__label--one" title="Update the synthetic zephyr, 10:00 – 10:30"><span class="cal-ev__title">Update the synthetic zephyr<\/span><span class="cal-ev__time"> · 10:00<\/span>/);
  const long = renderToStaticMarkup(createElement(EventLabel, { title: 'Long synthetic block', start: '14:00', end: '15:00', durationMs: 60 * 60_000 }));
  assert.match(long, /cal-ev__label--two".*<span class="cal-ev__title">Long synthetic block<\/span><span class="cal-ev__time">14:00 – 15:00<\/span>/);
});

test('Today shows the notice, not "Nothing planned today", when the Coach file cannot be read', () => {
  const day = (notices: CalendarSnapshot['notices']) => ({ from: '', to: '', generatedAt: '', events: [], now: [], notices } as unknown as CalendarSnapshot);
  const empty = [en.today.emptyDay, fr.today.emptyDay];
  const invalid = render(createElement(DayTimeline, { snapshot: day([{ source: 'coach', code: 'INVALID_TODAY' }]), onChanged: () => {} }));
  assert.ok(empty.every(text => !invalid.includes(text)));
  assert.ok([calendarEn, calendarFr].some(C => invalid.includes(C.sourceInvalid(C.sourceName.coach, 'INVALID_TODAY'))));
  const fine = render(createElement(DayTimeline, { snapshot: day([]), onChanged: () => {} }));
  assert.ok(empty.some(text => fine.includes(text)));
  // An item notice names the item but does not hide the empty-day line; a missing file is not a read failure.
  const item = { source: 'coach' as const, code: 'COACH_TIME_IGNORED', itemId: 'synthetic-id' };
  assert.deepEqual(dayNotices(day([item, { source: 'coach', code: 'SOURCE_MISSING' }])), [item]);
  assert.match(noticeText(item, calendarEn), /"synthetic-id".*all day/);
});
