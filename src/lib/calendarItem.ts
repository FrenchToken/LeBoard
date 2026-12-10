import type { CalendarCreatedBy, CalendarDefinition, CalendarEvent, CalendarProviderAccountView, CalendarSnapshot } from '../../shared/calendar';
import type { CalendarMessages } from '../i18n/calendar.en';
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import { calendarOccurrenceIdentity } from '../../shared/calendar-occurrence';

/*
 * A calendar item's context in its panel: where its link goes, and which agent you can ask about it.
 * Pure helpers, so the panel and the tests read the same rules.
 */

/** A Board path opens in the app; any other link opens in a new tab and is named by its host. */
export function itemLink(link: string | null): { href: string; internal: boolean; label: string } | null {
  if (!link) return null;
  if (/^\/(?!\/)/.test(link)) return { href: link, internal: true, label: link };
  try { return { href: link, internal: false, label: new URL(link).host }; } catch { return null; }
}

/**
 * Which main agent created the item, by its origin. Only the Coach's dated actions map today; another source
 * (for example a Tutor file) adds its own line here once it exists.
 */
const ASK_ROLE: Partial<Record<CalendarCreatedBy, PersonalRole>> = { coach: 'coach' };
export function askRole(event: Pick<CalendarEvent, 'source' | 'createdBy'>): PersonalRole | null {
  return event.source === 'coach' && event.createdBy ? ASK_ROLE[event.createdBy] ?? null : null;
}

export type AskBlock = 'unreachable' | 'missing' | 'unavailable' | 'disabled';
/**
 * Why the creator's chat cannot take a message now; null when it can (or while the first read is pending).
 * Only the server's `status` decides. `manual` (it runs when you start it, and your message starts it), `idle`,
 * `running` and `uncertain` all take a message: it is queued. `enabled: false` alone is not a block, because the
 * server reports a manual role as `manual` even when its automatic runs are off; it says `disabled` only for a
 * managed role that is turned off.
 */
export function askBlock(agents: PersonalAgentSnapshot[] | null, failed: boolean, role: PersonalRole): AskBlock | null {
  if (!agents) return failed ? 'unreachable' : null;
  const agent = agents.find(item => item.role === role);
  if (!agent) return 'missing';
  if (agent.status === 'unavailable') return 'unavailable';
  if (agent.status === 'disabled') return 'disabled';
  return null;
}

type Notice = CalendarSnapshot['notices'][number];
type NoticeMessages = Pick<CalendarMessages, 'timeIgnored' | 'timeIgnoredPrivate' | 'sourceInvalid' | 'stale' | 'sourceName'>;
/** A source that could not be read hides its items: the day must say so, never "Nothing planned". */
export const unreadable = (notice: Notice) => !notice.itemId && notice.code !== 'SOURCE_MISSING' && (notice.source === 'coach' || notice.source === 'trial');
/** The notices Today shows above its day: one per item whose times were dropped, one per unreadable source. */
export const dayNotices = (snapshot: Pick<CalendarSnapshot, 'notices'>) => snapshot.notices.filter(notice => notice.code === 'COACH_TIME_IGNORED' || unreadable(notice));
/** `masked`: on Today, the item names the private topic (lib/todayPrivacy), so its id is not said. */
export function noticeText(notice: Notice, C: NoticeMessages, masked = false): string {
  if (notice.code === 'COACH_TIME_IGNORED' && notice.itemId) return masked ? C.timeIgnoredPrivate : C.timeIgnored(notice.itemId);
  const name = C.sourceName[notice.source];
  return unreadable(notice) ? C.sourceInvalid(name, notice.code) : C.stale(name);
}

/* ───────────── Google and Microsoft accounts ───────────── */

export const PROVIDER_SOURCES = ['google', 'microsoft'] as const;
export const isProviderSource = (source: CalendarEvent['source']): source is 'google' | 'microsoft' => source === 'google' || source === 'microsoft';

/** A provider calendar belongs to its account by its ID prefix only: never by its title or its account label. */
export const belongsTo = (calendar: Pick<CalendarDefinition, 'id' | 'source'>, account: Pick<CalendarProviderAccountView, 'id' | 'provider'>) =>
  calendar.source === account.provider && calendar.id.startsWith(`${calendar.source}:${account.id}:`);

/** The same rule as the agent snapshot: shared/calendar-occurrence.ts. No identity, no merge. */
const linkKey = (event: CalendarEvent) => calendarOccurrenceIdentity(event);

/**
 * The same meeting read twice, once from the Mac and once from Google or Microsoft directly: show the provider copy once.
 * The only proof is an equal, non-empty external identifier AND the same original occurrence on both copies
 * (an all-day one by its civil original date; an old cache without that date keeps both copies),
 * and both calendars switched on. Equal titles or times prove nothing, and other occurrences of a series stay apart.
 */
export function withoutDuplicateCopies(events: CalendarEvent[], calendars: Pick<CalendarDefinition, 'id' | 'enabled'>[]): CalendarEvent[] {
  const enabled = new Set(calendars.filter(item => item.enabled).map(item => item.id));
  const direct = new Set(events.filter(event => isProviderSource(event.source) && enabled.has(event.calendarId)).map(linkKey).filter(Boolean));
  if (direct.size === 0) return events;
  return events.filter(event => {
    if (event.source !== 'eventkit' || !enabled.has(event.calendarId)) return true;
    const key = linkKey(event);
    return !key || !direct.has(key);
  });
}

const dedupedSnapshots = new WeakMap<CalendarSnapshot, CalendarSnapshot>();
/** The snapshot as the screens show it: the same object for the same input, so React memos hold. */
export function shownSnapshot(snapshot: CalendarSnapshot): CalendarSnapshot {
  let shown = dedupedSnapshots.get(snapshot);
  if (!shown) {
    const events = withoutDuplicateCopies(snapshot.events, snapshot.settings.calendars);
    shown = events.length === snapshot.events.length ? snapshot : { ...snapshot, events };
    dedupedSnapshots.set(snapshot, shown);
  }
  return shown;
}

/* ───────────── #446: a block opens the Board object it serves ───────────── */

/** The Board's own addresses. The page's origin is added at run time, so a test port or the dev server also counts. */
export const BOARD_ORIGINS = ['http://127.0.0.1:47831', 'http://localhost:47831'] as const;
export const boardOrigins = (): string[] =>
  [...BOARD_ORIGINS, ...(typeof window !== 'undefined' && window.location?.origin ? [window.location.origin] : [])];

/**
 * Where a block goes, read from its notes:
 * - `path`: a Board page (a full Board URL or a Board path that the router knows);
 * - `ticket`: a ticket reference (`#443` or `owner/repo#443`), resolved against the Work tickets on screen;
 * - `outside`: any other text or URL. It is shown as text and never opened or read.
 */
export type BlockTarget =
  | { kind: 'path'; path: string }
  | { kind: 'ticket'; number: number; repository: string | null; text: string }
  | { kind: 'outside'; text: string };

/** The « OÙ : » line, at the start of a line. `OU`, `Où` and a decomposed accent read the same; a list mark before it is allowed; the space before the colon may be a French no-break space. */
const WHERE_LINE = /^[^\S\r\n]*(?:[-*•][^\S\r\n]*)?O[UÙ][^\S\r\n]*:[^\S\r\n]*(\S.*)$/imu;
const TICKET_REF = /^(?:([A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}))?#([1-9]\d{0,8})$/;
/** A GitHub issue URL names a ticket too. It is matched to a Board ticket on screen; the URL itself is never opened. */
const GITHUB_ISSUE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/([1-9]\d{0,8})$/i;
function ticketOf(word: string): Extract<BlockTarget, { kind: 'ticket' }> | null {
  const ref = TICKET_REF.exec(word);
  if (ref) return { kind: 'ticket', number: Number(ref[2]), repository: ref[1] ?? null, text: word };
  const issue = GITHUB_ISSUE.exec(word);
  return issue ? { kind: 'ticket', number: Number(issue[2]), repository: issue[1], text: `${issue[1]}#${issue[2]}` } : null;
}
/** Quotes, brackets and end punctuation around the first word: « /projects/x », </x>, (/x). */
const trimWord = (word: string) => word.replace(/^[«"'(<\[]+/u, '').replace(/[»"')>\].,;:!?]+$/u, '');

/**
 * A path that stays on the Board: no backslash (a browser reads `/\x` as `//x`, another site), and resolved against
 * the Board it keeps the Board's origin.
 */
export function sameOriginPath(path: string): boolean {
  if (!/^\/(?!\/)/.test(path) || path.includes('\\')) return false;
  try { return new URL(path, 'http://board.local').origin === 'http://board.local'; } catch { return false; }
}

/** The Board path of a URL or a path, or null when it is not one of the Board's pages. */
export function boardPath(value: string, origins: readonly string[], known: (path: string) => boolean): string | null {
  if (value.includes('\\')) return null;
  let path: string | null = null;
  if (/^\/(?!\/)/.test(value)) path = value;
  else if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (origins.includes(url.origin)) path = `${url.pathname}${url.search}${url.hash}`;
    } catch { return null; }
  }
  return path && sameOriginPath(path) && known(path) ? path : null;
}

/** The target of the first « OÙ : » line of `notes`, or null when the notes have none. */
export function whereTarget(notes: string | null | undefined, origins: readonly string[], known: (path: string) => boolean): BlockTarget | null {
  if (!notes) return null;
  const line = WHERE_LINE.exec(notes.normalize('NFC'));
  if (!line) return null;
  const text = line[1].trim();
  const word = trimWord(text.replace(/^[«"'(<\[]\s*/u, '').split(/\s+/u)[0] ?? '');
  const path = boardPath(word, origins, known);
  if (path) return { kind: 'path', path };
  return ticketOf(word) ?? { kind: 'outside', text };
}

/** The block's target: its « OÙ : » line first, then its own link when that link is a Board page or a GitHub issue. */
export function blockTarget(event: Pick<CalendarEvent, 'detail' | 'link'>, origins: readonly string[], known: (path: string) => boolean): BlockTarget | null {
  const where = whereTarget(event.detail, origins, known);
  if (where) return where;
  if (!event.link) return null;
  const path = boardPath(event.link, origins, known);
  return path ? { kind: 'path', path } : ticketOf(event.link);
}

/** The notes cut into plain text and Board links. Any other URL stays plain text: the panel never opens or reads it. */
export function noteParts(notes: string, origins: readonly string[], known: (path: string) => boolean): { text: string; path?: string }[] {
  const parts: { text: string; path?: string }[] = [];
  let at = 0;
  for (const match of notes.matchAll(/(?<![^\s«("'<\[])(?:https?:\/\/[^\s»)"'>\]]+|\/(?!\/)[^\s»)"'>\]]*)/gu)) {
    const word = trimWord(match[0]);
    const path = boardPath(word, origins, known);
    if (!path) continue;
    const start = match.index!;
    if (start > at) parts.push({ text: notes.slice(at, start) });
    parts.push({ text: word, path });
    at = start + word.length;
  }
  if (at < notes.length) parts.push({ text: notes.slice(at) });
  return parts;
}
