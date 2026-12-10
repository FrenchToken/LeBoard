import { boardTimezone } from '../shared/board-settings';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CalendarAgentAuthorizedCommand, CalendarAgentEvent, CalendarAgentSnapshot, CalendarEvent, CalendarMutationReceipt, CalendarSnapshot, RoutineCalendarOutcome } from '../shared/calendar';
import type { LearningSnapshot } from '../shared/personal';
import type { Runtime } from './config';
import type { DatabaseSync } from 'node:sqlite';
import { CalendarStore, type CalendarTurn } from './calendar-store';
import { CalendarEventKit } from './calendar-eventkit';
import { CalendarAuthorizeSchema, CalendarError, CalendarExecuteSchema, CalendarProposalSchema, CalendarSuggestionSchema, CalendarRangeSchema, CalendarUpdateSchema, calendarHash, nextDay, overlaps, parisDay, parisTime } from './calendar-validation';
import { CalendarGitHub } from './calendar-github';
import { CalendarExtractions } from './calendar-extractions';
import type { CalendarMessages } from './calendar-messages';
import type { GithubData } from './github';
import type { PersonalRole } from '../shared/personal-agents';
import { TodayActionError } from './today-action';
import { nextScheduled } from './personal';
import { CalendarProviders, type CalendarProviderOptions } from './calendar-providers';
import { calendarCopiesForAgent } from './calendar-provider-events';
import { CalendarBlockWake } from './calendar-block-wake';
import type { PersonalEventInput } from '../shared/personal-agents';

/** One run record of a routine, from the routine's own receipts. Times are ISO; `day` stands in when a receipt has no time. */
export interface RoutineRunRecord {
  routineId: string; name: string; runId: string;
  startedAt: string | null; finishedAt: string | null; day?: string | null;
  outcome: RoutineCalendarOutcome; outputUrl: string | null; cause: string | null;
  /** The exact scheduled time this run answers, when the routine records it. */
  scheduledFor?: string | null;
  /** False: show this run only on a scheduled occurrence (a role turn is not a routine run by itself). */
  showUnmatched?: boolean;
}
export interface RoutineSchedule {
  id: string; title: string; rules: string[];
  /** Earliest known existence. Older days never acquire invented missed occurrences. */
  activeSince?: string;
  /** A routine keeps its own zone. Older adapters without one use the Board zone. */
  timezone?: string;
}
/** A run before its time by up to this much still answers that occurrence. */
const RUN_EARLY_MS = 10 * 60_000;
/** A run answers an occurrence until the next one, and at most this long after it. */
const RUN_WINDOW_MS = 12 * 3600_000;
/** Right after its time, an occurrence with no run yet is still "scheduled". */
const START_GRACE_MS = 15 * 60_000;

/**
 * Routine schedules and run records as read-only Calendar events (#158). Each scheduled occurrence takes the run that
 * answers it; a future one is `scheduled`; a past one with no run is `unknown`, never a guessed outcome. A run with no
 * scheduled occurrence (an on-demand run) is its own event.
 */
export function projectRoutines(schedules: RoutineSchedule[], records: RoutineRunRecord[], range: { from: string; to: string }, now: Date, observedAt = now.toISOString()): CalendarEvent[] {
  const events: CalendarEvent[] = [], used = new Set<RoutineRunRecord>(), from = Date.parse(range.from), to = Date.parse(range.to);
  const timeOf = (record: RoutineRunRecord) => { const value = record.startedAt ?? record.finishedAt; return value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null; };
  const event = (routineId: string, title: string, start: string, scheduledAt: string | null, record: RoutineRunRecord | null, outcome: RoutineCalendarOutcome) => {
    const id = scheduledAt ? `${routineId}:${scheduledAt}` : `${routineId}:run:${record!.runId}`;
    const item = sourceEvent('routine', id, title, start, routineId, observedAt);
    const end = record?.finishedAt && Date.parse(record.finishedAt) > Date.parse(start) ? record.finishedAt : null;
    item.end = end; item.sourceState = outcome; item.link = record?.outputUrl ?? null;
    item.state = outcome === 'done' || outcome === 'partial' ? 'done' : outcome === 'failed' ? 'missed' : 'planned';
    item.revision = calendarHash([id, outcome, record?.runId ?? null, record?.outputUrl ?? null]);
    item.routine = { routineId, name: title, scheduledAt, outcome, outputUrl: record?.outputUrl ?? null, startedAt: record?.startedAt ?? null, finishedAt: record?.finishedAt ?? null, cause: record?.cause ?? null };
    events.push(item);
  };
  for (const routine of schedules) {
    const timezone = routine.timezone ?? boardTimezone();
    const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    const mine = records.filter(record => record.routineId === routine.id);
    const firstRecord=mine.flatMap(record=>record.day?[`${record.day}T12:00:00Z`]:[record.startedAt,record.finishedAt].filter((v):v is string=>!!v)).sort()[0];
    const activeDay=dayFormat.format(new Date(routine.activeSince??firstRecord??now));
    const occurrences: string[] = [];
    for (const rule of routine.rules) {
      let after = new Date(from - 60000);
      for (let i = 0; i < 500; i++) {
        const at = nextScheduled(rule, after, timezone);
        if (!at || Date.parse(at) >= to || Date.parse(at) <= after.getTime()) break;
        if(dayFormat.format(new Date(at))>=activeDay)occurrences.push(at); after = new Date(at);
      }
    }
    occurrences.sort();
    occurrences.forEach((at, index) => {
      const time = Date.parse(at), next = occurrences[index + 1] ? Date.parse(occurrences[index + 1]) : Infinity, end = Math.min(next, time + RUN_WINDOW_MS);
      const record = mine.find(r => !used.has(r) && (r.scheduledFor ? Date.parse(r.scheduledFor) === time
        : (() => { const t = timeOf(r); return t !== null ? t >= time - RUN_EARLY_MS && t < end : r.day === dayFormat.format(new Date(at)); })())) ?? null;
      if (record) used.add(record);
      const outcome: RoutineCalendarOutcome = record ? record.outcome : time + START_GRACE_MS > now.getTime() ? 'scheduled' : 'unknown';
      event(routine.id, routine.title, at, at, record, outcome);
    });
  }
  const titles = new Map(schedules.map(s => [s.id, s.title]));
  for (const record of records) {
    if (used.has(record) || record.showUnmatched === false) continue;
    const t = timeOf(record);
    if (t === null || t < from || t >= to) continue;
    event(record.routineId, titles.get(record.routineId) ?? record.name, new Date(t).toISOString(), null, record, record.outcome);
  }
  return events;
}

interface CalendarSources {
  learning(): Promise<LearningSnapshot>;
  routines(): Promise<RoutineSchedule[]>;
  /** Run records of the routines. Absent: occurrences show their schedule only. */
  routineRuns?: () => Promise<RoutineRunRecord[]>;
  setTodayAction(id: string, raw: unknown): Promise<unknown>;
  github?: () => Promise<GithubData>;
}
export async function calendarNotification(title: string) {
  // Pass user text as argv; it never becomes AppleScript code.
  await promisify(execFile)('/usr/bin/osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title "La Régie"\nend run', '--', title], { timeout: 10000, maxBuffer: 16000 });
}
function sourceEvent(source: 'coach' | 'trial' | 'routine', id: string, title: string, start: string, sourceId: string, observedAt: string): CalendarEvent {
  return { id: `${source}:${id}`, calendarId: source, source, title, start, end: null, allDay: start.length === 10, due: null,
    ...(source === 'coach' ? { createdBy: 'coach' as const } : source === 'routine' ? { createdBy: 'system' as const } : {}),
    type: source === 'trial' ? 'learn' : null, state: 'planned', sourceState: null, revision: calendarHash([source, id, title, start]),
    provenance: { sourceId, label: source, observedAt, conversationId: null, messageId: null, commandId: null }, link: null,
    editableBy: [], editableFields: [], reminders: [], externalLink: null };
}

export class CalendarService {
  readonly store: CalendarStore;
  readonly eventKit: CalendarEventKit;
  readonly github: CalendarGitHub;
  readonly providers: CalendarProviders;
  readonly extractions: CalendarExtractions;
  private messages: CalendarMessages | null = null;
  private blockWake: CalendarBlockWake | null = null;
  private lastBlockCheck = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeTick: Promise<void> | null = null;
  private lastTick: number | null = null;
  constructor(readonly runtime: Runtime, db: DatabaseSync, private sources: CalendarSources,
    private notify: (title: string) => Promise<void> = calendarNotification, clock: () => Date = () => new Date(), providerOptions: CalendarProviderOptions = {}) {
    this.store = new CalendarStore(db, clock); this.eventKit = new CalendarEventKit(this.store, runtime);
    this.github = new CalendarGitHub(this.store, runtime, sources.github);
    this.providers = new CalendarProviders(this.store, runtime.demo, providerOptions);
    this.extractions = new CalendarExtractions(this.store, () => [...this.github.events(), ...this.providers.events()], event => this.extractionAgentEvent(event));
  }
  setMessages(messages: CalendarMessages) { this.messages = messages; }
  /** #343: `block-ended` goes to the Coach through this function (the personal-agent wake path). */
  setBlockWake(enqueue: (event: PersonalEventInput) => unknown) {
    this.blockWake = new CalendarBlockWake({ db: this.store.db, config: () => this.runtime.config.personal?.calendarBlockWake, timeZone: () => boardTimezone(),
      events: () => this.eventKit.blockEvents(), enqueue });
  }
  /** One block-ended check, at most once a minute from the tick. Exposed for tests. */
  checkBlockEnds(): void {
    if (!this.blockWake || this.runtime.demo) return;
    this.lastBlockCheck = this.store.clock().getTime();
    try { this.blockWake.check(this.lastBlockCheck); } catch { /* The next check reads again; nothing was recorded. */ }
  }
  start() {
    if (this.timer || this.runtime.demo) return;
    this.providers.start();
    this.store.claimReminders(this.store.clock(), true); this.lastTick = this.store.clock().getTime();
    // #322: open the Apple Calendar bridge again when it was connected and went quiet (start, then every tick, rate-limited inside).
    void this.eventKit.relaunchIfStale().catch(() => undefined);
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); void this.github.sync().catch(() => undefined); void this.eventKit.relaunchIfStale().catch(() => undefined); }, 5000).unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.providers.stop(); }
  async shutdown() { this.stop(); await Promise.allSettled([this.activeTick, this.github.shutdown(), this.providers.shutdown()]); }
  tick(): Promise<void> {
    if (this.runtime.demo) return Promise.resolve();
    if (!this.activeTick) this.activeTick = this.deliverTick().finally(() => { this.activeTick = null; });
    return this.activeTick;
  }
  private async deliverTick() {
    const now = this.store.clock(), recover = this.lastTick === null || now.getTime() - this.lastTick > 60_000;
    this.lastTick = now.getTime();
    if (now.getTime() - this.lastBlockCheck >= 60_000) this.checkBlockEnds();
    for (const reminder of this.store.claimReminders(now, recover)) {
      try { await this.notify(this.store.item(reminder.itemId).title); this.store.delivered(reminder.id, this.store.clock()); }
      catch { /* The durable failed claim remains visible. It is never retried. */ }
    }
  }
  private writable() { if (this.runtime.demo) throw new CalendarError('CALENDAR_DEMO_READ_ONLY', 403); }
  create(raw: unknown) { this.writable(); return this.store.create(raw); }
  settings(raw: unknown) { this.writable(); return this.store.updateSettings(raw); }
  private coachEvents(learning: LearningSnapshot): CalendarEvent[] {
    // A timed action sits in the grid at its hour; without an end it lasts 30 minutes. Without a start it stays all day.
    return learning.today.map(action => ({ ...sourceEvent('coach', action.id, action.title, action.start ?? action.date, action.sourceId, learning.observedAt),
      ...(action.start ? { end: action.end ?? new Date(Date.parse(action.start) + 30 * 60_000).toISOString() } : {}),
      detail: action.detail, due: action.due, state: action.state === 'open' ? 'planned' : action.state, sourceState: action.state, link: action.link,
      provenance: { sourceId: action.sourceId, label: action.source, observedAt: learning.observedAt, conversationId: null, messageId: null, commandId: null },
      revision: action.revision ?? calendarHash(action), editableBy: action.revision && action.state !== 'dropped' ? ['owner'] : [], editableFields: action.revision && action.state !== 'dropped' ? ['state'] : [],
    }));
  }
  async update(id: string, raw: unknown): Promise<CalendarMutationReceipt> {
    this.writable(); const input = CalendarUpdateSchema.parse(raw);
    if (id.startsWith('board:')) {
      if (this.store.item(id).proposal?.kind === 'change' && input.changes.state === 'planned') return this.extractions.acceptChange(id, input);
      return this.store.update(id, input);
    }
    if (!id.startsWith('coach:')) throw new CalendarError('CALENDAR_SOURCE_READ_ONLY', 403);
    if (Object.keys(input.changes).some(k => k !== 'state') || input.reminders !== undefined || !['planned', 'done'].includes(input.changes.state ?? '')) throw new CalendarError('CALENDAR_COACH_STATE_ONLY', 403);
    const hash = calendarHash(['coach-update', id, input]), prior = this.store.prior(input.requestId, hash);
    if (prior) return prior;
    // Reserve the fingerprint before crossing into the external source writer.
    this.store.claimSourceRequest(input.requestId, hash);
    try { await this.sources.setTodayAction(id.slice(6), { state: input.changes.state === 'done' ? 'done' : 'open', expectedRevision: input.expectedRevision }); }
    catch (error) { if (error instanceof TodayActionError && error.code === 'TODAY_ACTION_CONFLICT') throw new CalendarError('CALENDAR_REVISION_CONFLICT'); throw error; }
    const item = this.coachEvents(await this.sources.learning()).find(item => item.id === id);
    if (!item) throw new CalendarError('CALENDAR_ITEM_NOT_FOUND', 404);
    return this.store.transaction(() => this.store.prior(input.requestId, hash) ?? this.store.receipt(input.requestId, hash, { commandId: null, replayed: false, item }));
  }
  async snapshot(raw: unknown, { refresh = true }: { refresh?: boolean } = {}): Promise<CalendarSnapshot> {
    const range = CalendarRangeSchema.parse(raw), now = this.store.clock();
    // GitHub is a network read (about 4 s): what is known is served now, and the next read has the rest.
    if (refresh) {
      const syncing = this.github.sync().catch(() => undefined);
      await Promise.race([syncing, new Promise(done => setTimeout(done, 150))]);
    }
    void this.providers.sync(range);
    // Run records read receipts and logs: only when the Routines calendar is on.
    const routinesOn = this.store.settings().calendars.some(c => c.id === 'routine' && c.enabled);
    const [learning, routines, runs] = await Promise.allSettled([this.sources.learning(), this.sources.routines(), routinesOn ? this.sources.routineRuns?.() ?? Promise.resolve([]) : Promise.resolve([])]);
    const settings = this.store.settings(), enabled = new Set(settings.calendars.filter(c => c.enabled).map(c => c.id));
    const notices: CalendarSnapshot['notices'] = [], events = [...this.store.items(), ...this.eventKit.events(), ...this.github.events(), ...this.providers.events()];
    const github = this.github.snapshot();
    const providers = this.providers.snapshot();
    for (const account of providers.accounts) if (account.error) notices.push({ source: account.provider, code: account.error });
    if (github.scopes.some(scope => scope.state === 'stale')) notices.push({ source: 'github', code: 'CALENDAR_GITHUB_STALE' });
    if (learning.status === 'fulfilled') {
      const data = learning.value;
      events.push(...this.coachEvents(data));
      for (const action of data.today) if (action.timeIgnored) notices.push({ source: 'coach', code: 'COACH_TIME_IGNORED', itemId: action.id });
      for (const slot of data.trial?.slots ?? []) {
        const time = slot.declared?.answer === 'postpone' ? slot.declared.to : `${String(data.trial!.startHour).padStart(2, '0')}:00`;
        const start = time ? parisTime(slot.date, time) : null;
        const event = sourceEvent('trial', `${slot.date}:${slot.n}`, slot.title, start ?? slot.date, data.trial!.sourceId, data.observedAt);
        event.sourceState = slot.state;
        // A recorded check is activity, never a claim that the learning task was mastered.
        event.state = slot.state === 'declined' ? 'dropped' : 'planned';
        event.revision = calendarHash(slot); events.push(event);
      }
      for (const source of data.sources.filter(s => s.warning && /Coach dated actions|Trial/.test(s.label))) notices.push({ source: source.label.startsWith('Trial') ? 'trial' : 'coach', code: source.warning! });
    } else notices.push({ source: 'coach', code: 'CALENDAR_PERSONAL_UNAVAILABLE' }, { source: 'trial', code: 'CALENDAR_PERSONAL_UNAVAILABLE' });
    if (routines.status === 'fulfilled') {
      if (runs.status === 'rejected') notices.push({ source: 'routine', code: 'CALENDAR_ROUTINE_RUNS_UNAVAILABLE' });
      events.push(...projectRoutines(routines.value, runs.status === 'fulfilled' ? runs.value : [], range, now));
    } else notices.push({ source: 'routine', code: 'CALENDAR_ROUTINES_UNAVAILABLE' });
    const connection = this.eventKit.connection();
    if (connection.error) notices.push({ source: 'eventkit', code: connection.error });
    if (connection.state === 'connected' && (Date.parse(range.from) < Date.parse(connection.from!) || Date.parse(range.to) > Date.parse(connection.to!))) notices.push({ source: 'eventkit', code: 'EVENTKIT_PARTIAL_RANGE' });
    const day = parisDay(now), dayStart = parisTime(day, '00:00')!, dayEnd = parisTime(nextDay(day), '00:00')!;
    const reminders = this.store.reminders().filter(r => ['delivered', 'missed', 'failed', 'limited'].includes(r.state) && Date.parse(r.at) >= Date.parse(dayStart) && Date.parse(r.at) < Date.parse(dayEnd));
    const decorated = this.extractions.decorate(events);
    const visible = decorated.filter(e => enabled.has(e.calendarId) && overlaps(e, range.from, range.to));
    // Include today's reminder targets even when their display date is outside this range.
    for (const reminder of reminders) {
      const target = decorated.find(e => e.id === reminder.itemId);
      if (target && enabled.has(target.calendarId) && !visible.some(e => e.id === target.id)) visible.push(target);
    }
    const eventTime = (event: CalendarEvent) => Date.parse(event.allDay ? parisTime(event.start, '00:00')! : event.start);
    return { ...range, generatedAt: now.toISOString(), settings, events: visible.sort((a, b) => eventTime(a) - eventTime(b) || a.id.localeCompare(b.id)),
      now: enabled.has('board') ? reminders : [], eventKit: connection, github, providers,
      notices: [...new Map(notices.map(notice => [JSON.stringify([notice.source, notice.code, notice.itemId ?? null]), notice])).values()] };
  }
  agentEvent(event: CalendarEvent): CalendarAgentEvent {
    // A durable receipt can predate Owner marking the item personal. Check the current item as well.
    const personal = event.source === 'board' && (event.type === 'perso' || this.store.item(event.id).type === 'perso');
    const settings = this.store.settings(), access = personal ? 'busy' : settings.calendars.find(c => c.id === event.calendarId)?.agentAccess ?? 'busy';
    const interval = { id: this.store.opaqueId(event.id), start: event.start, end: event.end, allDay: event.allDay };
    return access === 'busy' ? { ...interval, access, title: 'Occupé' } : { ...interval, access, title: event.title, source: event.source, type: event.type, state: event.state, due: event.due, editableBy: event.editableBy,
      ...(event.createdBy ? { createdBy: event.createdBy } : {}) };
  }
  private extractionAgentEvent(event: CalendarEvent): CalendarAgentEvent {
    const projected = this.agentEvent(event);
    if (projected.access === 'busy' || event.source !== 'google' && event.source !== 'microsoft') return projected;
    const definitions = this.store.settings().calendars, enabled = new Set(definitions.filter(calendar => calendar.enabled).map(calendar => calendar.id));
    const copies = calendarCopiesForAgent([event, ...this.eventKit.events().filter(copy => enabled.has(copy.calendarId))], definitions);
    // A matched proposal's replay uses the same stricter privacy as the normal agent snapshot.
    return copies.busy.has(event.id) ? { id: projected.id, start: projected.start, end: projected.end, allDay: projected.allDay, access: 'busy', title: 'Occupé' } : projected;
  }
  async agentSnapshot(raw: unknown): Promise<CalendarAgentSnapshot> {
    const snapshot = await this.snapshot(raw), settings = this.store.settings();
    const enabled = new Set(settings.calendars.filter(c => c.enabled).map(c => c.id));
    const copies = calendarCopiesForAgent(snapshot.events.filter(e => enabled.has(e.calendarId)), settings.calendars);
    return { from: snapshot.from, to: snapshot.to, generatedAt: snapshot.generatedAt, timeZone: settings.timeZone, events: copies.events.map(e => {
      const event = this.agentEvent(e);
      return copies.busy.has(e.id) ? { id: event.id, start: event.start, end: event.end, allDay: event.allDay, access: 'busy' as const, title: 'Occupé' as const } : event;
    }) };
  }
  async agentList(raw: unknown) {
    const snapshot = await this.agentSnapshot(raw);
    const visible = new Set(snapshot.events.filter(e => e.access === 'titles' && e.source === 'board').map(e => e.id));
    return { ...snapshot, boardRevisions: this.store.items().filter(e => visible.has(this.store.opaqueId(e.id)))
      .map(e => ({ id: this.store.opaqueId(e.id), revision: e.revision })),
      eventReferences: this.extractions.agentReferences(new Set(snapshot.events.filter(e => e.access === 'titles' && ['board', 'github'].includes(e.source)).map(e => e.id))) };
  }
  agentReceipt(receipt: CalendarMutationReceipt) {
    const enabled = this.store.settings().calendars.find(c => c.id === receipt.item.calendarId)?.enabled;
    const item = enabled ? this.agentEvent(receipt.item) : null;
    return { commandId: receipt.commandId, replayed: receipt.replayed, item,
      expectedRevision: item?.access === 'titles' ? receipt.item.revision : null };
  }
  /** Agent-origin suggestion used only by the phase 1 automatic-command fallback, never as a human extraction. */
  suggest(raw: unknown, turn: CalendarTurn) {
    this.writable(); const input = CalendarSuggestionSchema.parse(raw);
    if (!turn.active) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    const provenance = this.store.provenance(input.provenance.label, turn);
    provenance.messageId = input.provenance.messageId;
    return this.agentReceipt(this.store.create({ requestId: input.requestId, item: input.item, reminders: input.reminders }, { proposed: true, provenance }));
  }
  async propose(raw: unknown, turn: CalendarTurn, recheck: () => void = () => {}) {
    this.writable(); const input = CalendarProposalSchema.parse(raw);
    if (!turn.active) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    if (!this.messages) throw new CalendarError('CALENDAR_SOURCE_UNAVAILABLE', 503);
    const resolved = await this.messages.resolve(input.source, turn);
    recheck();
    return this.extractions.extract(resolved.source, resolved.text, input.events, 'coordinator');
  }
  async proposePersonal(raw: unknown, role: Exclude<PersonalRole, 'editor'>, nativeId: string, recheck: () => void = () => {}) {
    this.writable(); const input = CalendarProposalSchema.parse(raw);
    if (!this.messages) throw new CalendarError('CALENDAR_SOURCE_UNAVAILABLE', 503);
    const resolved = await this.messages.personal(input.source, role, nativeId);
    recheck();
    return this.extractions.extract(resolved.source, resolved.text, input.events, role);
  }
  match(id: string, raw: unknown) { this.writable(); return this.extractions.match(id, raw); }
  authorize(raw: unknown, turn: CalendarTurn) {
    this.writable(); const input = CalendarAuthorizeSchema.parse(raw);
    if (!turn.active) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    if (!turn.human) {
      if (input.action.kind !== 'create') throw new CalendarError('CALENDAR_HUMAN_TURN_REQUIRED', 403);
      return { status: 'proposed' as const, receipt: this.suggest({ requestId: input.requestId, item: input.action.item, reminders: input.action.reminders,
        provenance: { messageId: turn.messageId, label: 'Proposition du coordinateur' } }, turn) };
    }
    if (input.action.kind === 'update') {
      input.action.itemId = this.store.resolveBoardId(input.action.itemId);
      if (!input.action.itemId.startsWith('board:')) throw new CalendarError('CALENDAR_SOURCE_READ_ONLY', 403);
      if (this.store.item(input.action.itemId).type === 'perso') throw new CalendarError('CALENDAR_PERSONAL_READ_ONLY', 403);
      CalendarUpdateSchema.parse({ requestId: input.requestId, expectedRevision: input.action.expectedRevision, changes: input.action.changes, reminders: input.action.reminders });
    }
    const command = this.store.authorize(input, turn), { action, ...identity } = command;
    const personal = (action.kind === 'create' ? action.item.type : action.changes.type) === 'perso' || this.store.executedItem(command.id)?.type === 'perso';
    const visible: CalendarAgentAuthorizedCommand = personal ? identity : command;
    return { status: 'authorized' as const, command: visible };
  }
  execute(raw: unknown, turn: CalendarTurn) {
    this.writable(); if (!turn.active) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    return this.agentReceipt(this.store.execute(CalendarExecuteSchema.parse(raw).commandId, turn.conversationId));
  }
}
