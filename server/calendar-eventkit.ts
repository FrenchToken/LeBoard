import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { CalendarConnection, CalendarEvent, CalendarExternalLink } from '../shared/calendar';
import type { Runtime } from './config';
import { CalendarStore } from './calendar-store';
import { withoutDomainBump } from './store';
import { BLOCK_WAKE_DEFAULTS, type BlockEvent } from './calendar-block-wake';
import { CalendarError, CalendarRangeSchema, calendarDate, calendarDay, calendarHash, calendarStamp, validCalendarTimes } from './calendar-validation';

const nativeId = z.string().min(1).max(1000);
const nativeCalendar = z.object({ id: nativeId, title: z.string().max(1000), account: z.string().max(1000).nullable(), color: z.string().regex(/^#[a-fA-F0-9]{6}$/) }).strict();
const nativeEvent = z.object({ eventIdentifier: nativeId, calendarId: nativeId, externalIdentifier: nativeId.nullable(), occurrenceStart: calendarStamp.nullable(),
  occurrenceDate: calendarDay.optional(),
  /**
   * #446, least data: full notes only for a block the Board's Coach wrote (`isCoachBlockTitle`: the exact upper case
   * track word, then « · »). Owner's view only: the agent projection, the block-ended signal and the bridge log never carry them.
   */
  notes: z.string().max(2000).optional(),
  /** #446: for any other event, only the Board link of its « OÙ : » line (a Board path or a ticket reference), never its text. */
  boardLink: z.string().max(500).optional(),
  title: z.string().max(1000), start: calendarDate, end: calendarDate.nullable(), allDay: z.boolean(), modifiedAt: calendarStamp.nullable(), cancelled: z.boolean(),
}).strict().refine(validCalendarTimes, 'CALENDAR_INVALID_INTERVAL');
export const EventKitSnapshotSchema = z.object({ state: z.enum(['connected', 'denied', 'not-determined', 'unavailable']), settingsVersion: z.number().int().positive(),
  from: calendarStamp, to: calendarStamp, calendars: z.array(nativeCalendar).max(500), events: z.array(nativeEvent).max(10000),
}).strict();
export type NativeCalendarEvent = z.infer<typeof nativeEvent>;
type NativeSnapshot = z.infer<typeof EventKitSnapshotSchema>;
/** #446: what `boardLink` may hold: a Board path, or a ticket reference `#N` / `owner/repo#N`. Anything else is dropped. */
export const BOARD_LINK = /^(?:\/(?!\/)[^\s\\]*|(?:[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99})?#[1-9]\d{0,8})$/;
/** A Board link that stays on the Board: its shape, and a path that keeps the Board's origin. */
export const boardLinkOk = (link: string) => BOARD_LINK.test(link)
  && (!link.startsWith('/') || (() => { try { return new URL(link, 'http://board.local').origin === 'http://board.local'; } catch { return false; } })());
/**
 * #446 round 3: a block the Board's Coach wrote. Stricter than the block-ended signal's own rule (#343,
 * `startsWithTrackWord`, which stays as it is): the exact UPPER CASE track word, then « · ». « NETWORK · Écrire » is one;
 * « network drinks », « Admin: RDV banque » and « Learn French » are not. The bridge applies the same rule (Format.swift).
 */
export function isCoachBlockTitle(title: string, words: readonly string[]): boolean {
  const text = title.trimStart();
  return words.some(word => {
    const w = word.trim();
    if (!w || w !== w.toUpperCase() || !text.startsWith(w)) return false;
    return /^[^\S\r\n]*·/u.test(text.slice(w.length));
  });
}
/**
 * #446, least data, checked again on the server: notes stay only on a Coach block (title starts with a track word),
 * a Board link stays only in its own shape. A bridge that sends more has the rest dropped before anything is stored.
 */
export function leastNotes(event: NativeCalendarEvent, words: readonly string[]): NativeCalendarEvent {
  const { notes, boardLink, ...rest } = event;
  const block = isCoachBlockTitle(event.title, words);
  return { ...rest, ...(block && notes ? { notes } : {}), ...(!block && boardLink && boardLinkOk(boardLink) ? { boardLink } : {}) };
}
const eventKey = (event: NativeCalendarEvent) => [event.eventIdentifier, event.occurrenceStart ?? 'single'];
const key = (event: NativeCalendarEvent) => calendarHash(eventKey(event));
/** #322: the Board opens a stale bridge again at most once in this interval. */
export const RELAUNCH_INTERVAL_MS = 10 * 60_000;
/** #330: a launched bridge that posts no snapshot for this long is stuck (for example on a hidden permission prompt). */
export const NO_SNAPSHOT_RESTART_MS = 2 * 60_000;
const HEARTBEAT_STALE_MS = 90_000;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

/**
 * #330: stop the running bridge named by its pid file, so the next open starts a fresh process.
 * Only a process whose executable is the bridge app is signalled: a pid reused by another program is left alone.
 * SIGTERM first (the app quits and frees its lock), SIGKILL after 3 s. Returns the stopped pid, or null.
 */
export async function terminateBridge(pidPath: string): Promise<number | null> {
  const pid = Number((await readFile(pidPath, 'utf8').catch(() => '')).trim());
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return null;
  const { stdout } = await promisify(execFile)('/bin/ps', ['-p', String(pid), '-o', 'comm='], { timeout: 5000 }).catch(() => ({ stdout: '' }));
  const command = String(stdout).trim();
  if (!command.endsWith('/CalendarBridge') || !command.includes('Master Board Calendars.app/')) return null;
  try { process.kill(pid, 'SIGTERM'); } catch { return null; }
  for (let i = 0; i < 30 && alive(pid); i++) await pause(100);
  if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } for (let i = 0; i < 10 && alive(pid); i++) await pause(100); }
  return pid;
}
const disconnected = (): CalendarConnection => ({ state: 'disconnected', from: null, to: null, lastSyncedAt: null, error: null });

/** No fallback may choose between copies. Phase 1 exposes this result but performs no calendar mutation. */
export function resolveCalendarLink(link: CalendarExternalLink, events: NativeCalendarEvent[], masterCalendarId: string) {
  const sameOccurrence = (event: NativeCalendarEvent) => event.occurrenceStart === null || event.occurrenceStart === link.occurrenceStart;
  const exact = events.filter(event => event.eventIdentifier === link.eventIdentifier && sameOccurrence(event));
  if (exact.length === 1) return { state: 'linked' as const, event: exact[0], agentEditable: exact[0].calendarId === masterCalendarId };
  const copies = link.externalIdentifier ? events.filter(event => event.externalIdentifier === link.externalIdentifier && sameOccurrence(event)) : [];
  if (exact.length === 0 && copies.length === 1 && copies[0].calendarId === masterCalendarId) return { state: 'linked' as const, event: copies[0], agentEditable: true };
  return { state: copies.length || exact.length ? 'needs-review' as const : 'missing' as const, event: null, agentEditable: false };
}

export class CalendarEventKit {
  private readonly token: string;
  readonly configPath: string;
  constructor(readonly store: CalendarStore, readonly runtime: Runtime,
    private launch: (app: string, config: string) => Promise<void> = async (app, config) => { await access(app); await promisify(execFile)('/usr/bin/open', ['-n', '-a', app, '--args', '--config', config], { timeout: 10000 }); },
    private terminate: (pidPath: string) => Promise<number | null> = terminateBridge) {
    this.token = store.meta('bridge-token') ?? randomBytes(32).toString('hex');
    store.setMeta('bridge-token', this.token);
    this.configPath = join(runtime.dataDir, 'calendar', 'bridge.json');
  }
  authenticates(token: string) { return /^[a-f0-9]{64}$/.test(token) && timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(this.token, 'hex')); }
  connection(): CalendarConnection {
    const saved: CalendarConnection = JSON.parse(this.store.meta('eventkit-connection') ?? JSON.stringify(disconnected()));
    const heartbeat = this.store.meta('eventkit-heartbeat');
    const connectingAt = this.store.meta('eventkit-connect-at');
    if (saved.state === 'connecting' && connectingAt && this.store.clock().getTime() - Date.parse(connectingAt) > 90_000) return { ...saved, state: 'unavailable', error: 'EVENTKIT_CONNECTION_TIMEOUT' };
    if (saved.state === 'connected' && (!heartbeat || this.store.clock().getTime() - Date.parse(heartbeat) > HEARTBEAT_STALE_MS)) return { ...saved, state: 'unavailable', error: 'EVENTKIT_BRIDGE_OFFLINE' };
    return saved;
  }
  /** True when the most recent accept() changed calendar state, calendars, or events (not just a heartbeat/timestamp). */
  lastAcceptChanged = false;
  private setConnection(connection: CalendarConnection, silent = false) {
    const write = () => this.store.setMeta('eventkit-connection', JSON.stringify(connection));
    if (silent) withoutDomainBump(this.store.db, write); else write();
    return connection;
  }
  /**
   * Writes the bridge config and opens the app: the one launch path, for Connect and for the relaunch.
   * #330: a running bridge is stopped first. `open -n` alone started a second process that lost the lock and quit,
   * so the stuck one kept running and Reconnect changed nothing.
   */
  private async start() {
    await mkdir(join(this.runtime.dataDir, 'calendar'), { recursive: true, mode: 0o700 });
    await writeFile(this.configPath, JSON.stringify({ url: `http://127.0.0.1:${this.runtime.port}`, token: this.token }), { mode: 0o600 });
    await chmod(this.configPath, 0o600);
    await this.terminate(`${this.configPath}.pid`).catch(() => null);
    withoutDomainBump(this.store.db, () => this.store.setMeta('eventkit-launch-at', this.store.clock().toISOString()));
    await this.launch(resolve('native/CalendarBridge/build/Master Board Calendars.app'), this.configPath);
  }
  async connect(): Promise<CalendarConnection> {
    if (this.runtime.demo) throw new CalendarError('CALENDAR_DEMO_READ_ONLY', 403);
    const next = { ...this.connection(), state: 'connecting' as const, error: null };
    this.setConnection(next);
    withoutDomainBump(this.store.db, () => this.store.setMeta('eventkit-connect-at', this.store.clock().toISOString()));
    try { await this.start(); }
    catch { this.setConnection({ ...next, state: 'unavailable', error: 'EVENTKIT_APP_UNAVAILABLE' }); throw new CalendarError('EVENTKIT_APP_UNAVAILABLE', 503); }
    return next;
  }
  private relaunching: Promise<boolean> | null = null;
  /**
   * Why the bridge should be opened again, or null.
   * - offline (#322): it reported a state (connected, denied or not determined), then its heartbeat went older than 90 s.
   * - no-snapshot (#330): it was opened and has posted nothing for 2 min since.
   */
  staleReason(): 'offline' | 'no-snapshot' | null {
    const saved: CalendarConnection = JSON.parse(this.store.meta('eventkit-connection') ?? JSON.stringify(disconnected()));
    const now = this.store.clock().getTime(), heartbeat = this.store.meta('eventkit-heartbeat'), launchedAt = this.store.meta('eventkit-launch-at');
    const beat = heartbeat ? Date.parse(heartbeat) : null;
    if (saved.state === 'connected' && (beat === null || now - beat > HEARTBEAT_STALE_MS)) return 'offline';
    if ((saved.state === 'denied' || saved.state === 'not-determined') && beat !== null && now - beat > HEARTBEAT_STALE_MS) return 'offline';
    if (saved.state !== 'disconnected' && launchedAt && (beat === null || beat < Date.parse(launchedAt)) && now - Date.parse(launchedAt) > NO_SNAPSHOT_RESTART_MS) return 'no-snapshot';
    return null;
  }
  /**
   * #322: after a restart, an install or a reboot, nothing opened the bridge again, so the calendar stayed empty for 13 days.
   * When he connected once (saved state connected) and the heartbeat is older than 90 s, open the app again,
   * at most once per 10 minutes (persisted, so a restart loop does not open it again). Never in demo mode.
   * The saved state stays connected: the next snapshot from the app clears the offline state by itself.
   * #330: also when an opened bridge posted no snapshot for 2 min; the running process is stopped first (see start).
   */
  relaunchIfStale(): Promise<boolean> {
    if (this.runtime.demo || this.relaunching) return this.relaunching ?? Promise.resolve(false);
    const now = this.store.clock().getTime(), last = this.store.meta('eventkit-relaunch-at');
    if (!this.staleReason()) return Promise.resolve(false);
    if (last && now - Date.parse(last) < RELAUNCH_INTERVAL_MS) return Promise.resolve(false);
    withoutDomainBump(this.store.db, () => this.store.setMeta('eventkit-relaunch-at', new Date(now).toISOString()));
    this.relaunching = this.start().then(() => true, () => false).finally(() => { this.relaunching = null; });
    return this.relaunching;
  }
  /** #446: the words that mark a Coach block (the #343 config, else its defaults). Private: sent only to the local bridge. */
  blockWords(): readonly string[] { return this.runtime.config.personal?.calendarBlockWake?.trackWords ?? BLOCK_WAKE_DEFAULTS.trackWords; }
  request() {
    const now = this.store.clock().getTime(), settings = this.store.settings();
    return { settingsVersion: settings.version, calendarIds: settings.calendars.filter(c => c.source === 'eventkit' && c.enabled).map(c => c.id.slice('eventkit:'.length)),
      from: new Date(now - 7 * 86400_000).toISOString(), to: new Date(now + 60 * 86400_000).toISOString(), blockWords: [...this.blockWords()] };
  }
  accept(raw: unknown): CalendarConnection {
    const parsed = EventKitSnapshotSchema.parse(raw), now = this.store.clock(), words = this.blockWords();
    const snapshot = { ...parsed, events: parsed.events.map(event => leastNotes(event, words)) };
    CalendarRangeSchema.parse({ from: snapshot.from, to: snapshot.to });
    if (Date.parse(snapshot.from) < now.getTime() - 8 * 86400_000 || Date.parse(snapshot.to) > now.getTime() + 61 * 86400_000) throw new CalendarError('EVENTKIT_RANGE_INVALID', 400);
    const ids = snapshot.calendars.map(c => c.id);
    if (new Set(ids).size !== ids.length || new Set(snapshot.events.map(key)).size !== snapshot.events.length) throw new CalendarError('EVENTKIT_DUPLICATE_ID', 400);
    if (snapshot.state !== 'connected' && (snapshot.events.length || snapshot.calendars.length)) throw new CalendarError('EVENTKIT_INVALID_STATE', 400);
    return this.store.transaction(() => {
      const settings = this.store.settings();
      if (snapshot.settingsVersion !== settings.version) throw new CalendarError('CALENDAR_SETTINGS_CONFLICT');
      const selected = new Set(settings.calendars.filter(c => c.source === 'eventkit' && c.enabled).map(c => c.id.slice('eventkit:'.length)));
      if (snapshot.events.some(e => !selected.has(e.calendarId) || !ids.includes(e.calendarId))) throw new CalendarError('EVENTKIT_UNSELECTED_CALENDAR', 403);
      const prevRaw = this.store.meta('eventkit-snapshot');
      const prev = prevRaw ? JSON.parse(prevRaw) as NativeSnapshot : null;
      const semanticSame = prev !== null
        && prev.state === snapshot.state
        && JSON.stringify(prev.calendars) === JSON.stringify(snapshot.calendars)
        && JSON.stringify(prev.events) === JSON.stringify(snapshot.events);
      const beforeVersion = settings.version;
      withoutDomainBump(this.store.db, () => this.store.setMeta('eventkit-heartbeat', now.toISOString()));
      if (snapshot.state === 'connected') this.store.discover(snapshot.calendars.map(c => ({ ...c, id: `eventkit:${c.id}`, source: 'eventkit' as const })));
      const settingsChanged = this.store.settings().version !== beforeVersion;
      const changed = !semanticSame || settingsChanged;
      this.lastAcceptChanged = changed;
      const writeSnapshot = () => this.store.setMeta('eventkit-snapshot', JSON.stringify(snapshot));
      if (changed) writeSnapshot();
      else withoutDomainBump(this.store.db, writeSnapshot);
      return this.setConnection({ state: snapshot.state, lastSyncedAt: snapshot.state === 'connected' ? now.toISOString() : null,
        from: snapshot.state === 'connected' ? snapshot.from : null, to: snapshot.state === 'connected' ? snapshot.to : null,
        error: snapshot.state === 'connected' ? null : snapshot.state === 'denied' ? 'EVENTKIT_ACCESS_DENIED'
          : snapshot.state === 'not-determined' ? 'EVENTKIT_ACCESS_NOT_DETERMINED' : 'EVENTKIT_UNAVAILABLE' }, !changed);
    });
  }
  /** #343: the timed events of the last snapshot, with their native occurrence and calendar name, for the block-ended signal. */
  blockEvents(): BlockEvent[] {
    const raw = this.store.meta('eventkit-snapshot');
    if (!raw) return [];
    const snapshot: NativeSnapshot = JSON.parse(raw);
    if (snapshot.state !== 'connected') return [];
    const names = new Map(snapshot.calendars.map(c => [c.id, c.title]));
    return snapshot.events.map(event => ({ eventId: event.eventIdentifier, occurrence: event.occurrenceStart ?? event.start, title: event.title, start: event.start,
      end: event.end, allDay: event.allDay, cancelled: event.cancelled, calendar: names.get(event.calendarId) ?? '' }));
  }
  events(): CalendarEvent[] {
    const raw = this.store.meta('eventkit-snapshot');
    if (!raw) return [];
    const snapshot: NativeSnapshot = JSON.parse(raw);
    if (snapshot.state !== 'connected') return [];
    return snapshot.events.map(event => ({
      id: `eventkit:${key(event)}`, calendarId: `eventkit:${event.calendarId}`, source: 'eventkit', title: event.title || 'Sans titre',
      start: event.start, end: event.end, allDay: event.allDay, due: null, type: null, state: event.cancelled ? 'dropped' : 'planned', sourceState: null,
      provenance: { sourceId: `eventkit:${event.calendarId}`, label: 'Calendrier', observedAt: this.connection().lastSyncedAt ?? '', conversationId: null, messageId: null, commandId: null },
      link: event.boardLink ?? null, ...(event.notes ? { detail: event.notes } : {}), revision: calendarHash(event), editableBy: [], editableFields: [], reminders: [],
      externalLink: { eventIdentifier: event.eventIdentifier, externalIdentifier: event.externalIdentifier, calendarId: event.calendarId, occurrenceStart: event.occurrenceStart ?? event.start,
        ...(event.allDay && (event.occurrenceDate || !event.occurrenceStart) ? { occurrenceDate: event.occurrenceDate ?? event.start } : {}), state: 'linked' },
    }));
  }
}
