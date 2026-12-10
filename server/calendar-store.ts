import { boardTimezone } from '../shared/board-settings';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CalendarAuthorizedCommand, CalendarCommandAction, CalendarCreatedBy, CalendarDefinition, CalendarEvent, CalendarItemCreate, CalendarItemUpdate, CalendarMutationReceipt, CalendarProvenance, CalendarReminder, CalendarReminderRequest, CalendarSettings } from '../shared/calendar';
import { CalendarError, CalendarCreateSchema, CalendarUpdateSchema, CalendarSettingsSchema, CalendarAuthorizeSchema, calendarHash, parisDay, validCalendarTimes } from './calendar-validation';

export interface CalendarTurn { conversationId: string; turnId: string; messageId: string; human: boolean; active: boolean }
type Row = { payload: string };
const definitions: CalendarDefinition[] = [
  { id: 'board', source: 'board', title: 'La Régie', color: '#6988e8' },
  { id: 'coach', source: 'coach', title: 'Coach', color: '#db9c53' },
  { id: 'trial', source: 'trial', title: 'Essai', color: '#b681d8' },
  { id: 'routine', source: 'routine', title: 'Routines', color: '#69a99c' },
].map(c => ({ ...c, account: null, enabled: c.id !== 'routine', agentAccess: 'titles' })) as CalendarDefinition[];
const fields: CalendarEvent['editableFields'] = ['title', 'start', 'end', 'allDay', 'type', 'due', 'link', 'state', 'reminders'];

export class CalendarStore {
  constructor(readonly db: DatabaseSync, readonly clock: () => Date = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS calendar_items(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calendar_commands(id TEXT PRIMARY KEY,scope_id TEXT NOT NULL,turn_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS calendar_receipts(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calendar_source_requests(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calendar_reminders(id TEXT PRIMARY KEY,item_id TEXT NOT NULL REFERENCES calendar_items(id),at TEXT NOT NULL,requested_by TEXT NOT NULL,state TEXT NOT NULL,delivered_at TEXT,attempted_at TEXT,agent_day TEXT);
      CREATE INDEX IF NOT EXISTS calendar_due_reminders ON calendar_reminders(state,at);
      CREATE TABLE IF NOT EXISTS calendar_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
    this.db.prepare('INSERT OR IGNORE INTO calendar_meta VALUES(?,?)').run('settings', JSON.stringify({ schemaVersion: 1, version: 1, timeZone: boardTimezone(), calendars: definitions }));
    this.db.prepare('INSERT OR IGNORE INTO calendar_meta VALUES(?,?)').run('agent-secret', randomBytes(32).toString('hex'));
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  meta(key: string): string | null { return (this.db.prepare('SELECT value FROM calendar_meta WHERE key=?').get(key) as { value: string } | undefined)?.value ?? null; }
  setMeta(key: string, value: string) { this.db.prepare('INSERT INTO calendar_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
  deleteMeta(key: string) { this.db.prepare('DELETE FROM calendar_meta WHERE key=?').run(key); }
  settings(): CalendarSettings { return JSON.parse(this.meta('settings')!); }
  updateSettings(raw: unknown): CalendarSettings {
    const input = CalendarSettingsSchema.parse(raw);
    return this.transaction(() => {
      const previous = this.settings();
      if (previous.version !== input.expectedVersion) throw new CalendarError('CALENDAR_SETTINGS_CONFLICT');
      if (input.calendars.some(c => !previous.calendars.some(p => p.id === c.id))) throw new CalendarError('CALENDAR_NOT_FOUND', 404);
      const calendars = previous.calendars.map(c => ({ ...c, ...input.calendars.find(p => p.id === c.id) }));
      const next = { ...previous, version: previous.version + 1, calendars };
      this.setMeta('settings', JSON.stringify(next)); return next;
    });
  }
  /** Calendar discovery never enables a new calendar or widens agent access. */
  discover(calendars: Omit<CalendarDefinition, 'enabled' | 'agentAccess'>[], prefix = 'eventkit:') {
    const previous = this.settings(), existing = new Map(previous.calendars.map(c => [c.id, c]));
    const found = [...calendars].sort((a, b) => a.id.localeCompare(b.id)).map(c => ({ ...c, enabled: existing.get(c.id)?.enabled ?? false, agentAccess: existing.get(c.id)?.agentAccess ?? 'busy' as const }));
    // Keep this source at its old place: another account's discovery must not move it and bump the version.
    const others = previous.calendars.filter(c => !c.id.startsWith(prefix)), at = previous.calendars.findIndex(c => c.id.startsWith(prefix));
    const place = at < 0 ? others.length : previous.calendars.slice(0, at).filter(c => !c.id.startsWith(prefix)).length;
    const next = [...others.slice(0, place), ...found, ...others.slice(place)];
    if (JSON.stringify(previous.calendars) !== JSON.stringify(next)) this.setMeta('settings', JSON.stringify({ ...previous, version: previous.version + 1, calendars: next }));
  }
  opaqueId(id: string) { return createHmac('sha256', this.meta('agent-secret')!).update(id).digest('hex'); }
  resolveBoardId(id: string) { return this.items().find(item => this.opaqueId(item.id) === id)?.id ?? id; }
  reminders(itemId?: string): CalendarReminder[] {
    const rows = this.db.prepare(`SELECT * FROM calendar_reminders${itemId ? ' WHERE item_id=?' : ''} ORDER BY at,id`).all(...(itemId ? [itemId] : [])) as unknown as { id: string; item_id: string; at: string; requested_by: 'owner' | 'agent'; state: CalendarReminder['state']; delivered_at: string | null }[];
    return rows.map(r => ({ id: r.id, itemId: r.item_id, at: r.at, requestedBy: r.requested_by, state: r.state, deliveredAt: r.delivered_at }));
  }
  items(): CalendarEvent[] { return (this.db.prepare('SELECT payload FROM calendar_items ORDER BY rowid').all() as Row[]).map(r => { const item = JSON.parse(r.payload); return { ...item, reminders: this.reminders(item.id) }; }); }
  item(id: string): CalendarEvent {
    const row = this.db.prepare('SELECT payload FROM calendar_items WHERE id=?').get(id) as Row | undefined;
    if (!row) throw new CalendarError('CALENDAR_ITEM_NOT_FOUND', 404);
    return { ...JSON.parse(row.payload), reminders: this.reminders(id) };
  }
  /** Internal transaction helper. Public mutation routes validate source, revisions and authorization first. */
  save(item: CalendarEvent) { this.db.prepare('INSERT INTO calendar_items VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(item.id, JSON.stringify({ ...item, reminders: [] })); }
  prior(id: string, hash: string): CalendarMutationReceipt | null {
    const source = this.db.prepare('SELECT input_hash FROM calendar_source_requests WHERE id=?').get(id) as { input_hash: string } | undefined;
    if (source && source.input_hash !== hash) throw new CalendarError('CALENDAR_REQUEST_CONFLICT');
    const row = this.db.prepare('SELECT input_hash,payload FROM calendar_receipts WHERE id=?').get(id) as { input_hash: string; payload: string } | undefined;
    if (!row) return null;
    if (row.input_hash !== hash) throw new CalendarError('CALENDAR_REQUEST_CONFLICT');
    return { ...JSON.parse(row.payload), replayed: true };
  }
  claimSourceRequest(id: string, hash: string) {
    this.transaction(() => {
      this.prior(id, hash);
      this.db.prepare('INSERT OR IGNORE INTO calendar_source_requests VALUES(?,?)').run(id, hash);
    });
  }
  receipt(id: string, hash: string, receipt: CalendarMutationReceipt) {
    this.db.prepare('INSERT INTO calendar_receipts VALUES(?,?,?)').run(id, hash, JSON.stringify(receipt)); return receipt;
  }
  provenance(label: string, turn?: CalendarTurn, commandId: string | null = null): CalendarProvenance {
    return { sourceId: 'board', label, observedAt: this.clock().toISOString(), conversationId: turn?.conversationId ?? null, messageId: turn?.messageId ?? null, commandId };
  }
  private replaceReminders(item: CalendarEvent, requests: CalendarReminderRequest[], requestedBy: 'owner' | 'agent', active: boolean) {
    const previous = new Map(this.reminders(item.id).filter(r => ['inactive', 'pending'].includes(r.state)).map(r => [r.at, r.requestedBy]));
    this.db.prepare("UPDATE calendar_reminders SET state='cancelled' WHERE item_id=? AND state IN ('pending','inactive')").run(item.id);
    for (const request of requests) this.db.prepare('INSERT INTO calendar_reminders VALUES(?,?,?,?,?,NULL,NULL,NULL)').run(
      randomUUID(), item.id, new Date(request.at).toISOString(), previous.get(new Date(request.at).toISOString()) ?? requestedBy,
      !active ? 'inactive' : Date.parse(request.at) < this.clock().getTime() ? 'missed' : 'pending',
    );
  }
  createInTransaction(input: CalendarItemCreate, state: 'planned' | 'proposed', provenance: CalendarProvenance, requestedBy: 'owner' | 'agent', createdBy: CalendarCreatedBy, stableId?: string): CalendarEvent {
    const item: CalendarEvent = { ...input.item, id: stableId ?? `board:${randomUUID()}`, calendarId: 'board', source: 'board', state, sourceState: null, provenance, createdBy,
      revision: '1', editableBy: input.item.type === 'perso' ? ['owner'] : ['owner', 'coordinator'], editableFields: fields, reminders: [], externalLink: null };
    this.save(item); this.replaceReminders(item, input.reminders, requestedBy, state === 'planned'); return this.item(item.id);
  }
  create(raw: unknown, options: { proposed?: boolean; provenance?: CalendarProvenance } = {}) {
    const input = CalendarCreateSchema.parse(raw), hash = calendarHash(['create', input, { ...options,
      ...(options.provenance ? { provenance: { ...options.provenance, observedAt: null } } : {}) }]);
    return this.transaction(() => this.prior(input.requestId, hash) ?? this.receipt(input.requestId, hash, { commandId: null, replayed: false,
      item: this.createInTransaction(input, options.proposed ? 'proposed' : 'planned', options.provenance ?? this.provenance('Owner'), options.proposed ? 'agent' : 'owner', options.proposed ? 'coordinator' : 'owner') }));
  }
  updateInTransaction(id: string, input: CalendarItemUpdate, commandId: string | null = null) {
    const old = this.item(id);
    if (old.revision !== input.expectedRevision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    const item = { ...old, ...input.changes, revision: String(Number(old.revision) + 1), provenance: { ...old.provenance, commandId: commandId ?? old.provenance.commandId } };
    item.editableBy = item.type === 'perso' ? ['owner'] : ['owner', 'coordinator'];
    if (!validCalendarTimes(item)) throw new CalendarError('CALENDAR_INVALID_INTERVAL', 400);
    this.save(item);
    if (input.reminders !== undefined) this.replaceReminders(item, input.reminders, 'owner', item.state === 'planned');
    if (item.state === 'done' || item.state === 'dropped') this.db.prepare("UPDATE calendar_reminders SET state='cancelled' WHERE item_id=? AND state IN ('pending','inactive')").run(id);
    return this.item(id);
  }
  update(id: string, raw: unknown) {
    const input = CalendarUpdateSchema.parse(raw), hash = calendarHash(['update', id, input]);
    return this.transaction(() => this.prior(input.requestId, hash) ?? this.receipt(input.requestId, hash, { commandId: null, replayed: false, item: this.updateInTransaction(id, input) }));
  }
  authorize(raw: unknown, turn: CalendarTurn): CalendarAuthorizedCommand {
    const input = CalendarAuthorizeSchema.parse(raw);
    if (!turn.active || !turn.human) throw new CalendarError('CALENDAR_HUMAN_TURN_REQUIRED', 403);
    const hash = calendarHash([turn.conversationId, turn.turnId, input]);
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM calendar_commands WHERE id=?').get(input.requestId) as { input_hash: string; payload: string } | undefined;
      if (prior) { if (prior.input_hash !== hash) throw new CalendarError('CALENDAR_COMMAND_CONFLICT'); return JSON.parse(prior.payload); }
      const count = (this.db.prepare('SELECT COUNT(*) AS n FROM calendar_commands WHERE turn_id=?').get(turn.turnId) as { n: number }).n;
      if (count >= 5) throw new CalendarError('CALENDAR_COMMAND_LIMIT');
      const command: CalendarAuthorizedCommand = { id: input.requestId, conversationId: turn.conversationId, turnId: turn.turnId, messageId: turn.messageId,
        action: input.action, createdAt: this.clock().toISOString(), executedAt: null };
      this.db.prepare('INSERT INTO calendar_commands VALUES(?,?,?,?,?,NULL)').run(command.id, turn.conversationId, turn.turnId, hash, JSON.stringify(command)); return command;
    });
  }
  executedItem(commandId: string): CalendarEvent | null {
    const row = this.db.prepare('SELECT result FROM calendar_commands WHERE id=?').get(commandId) as { result: string | null } | undefined;
    return row?.result ? this.item(JSON.parse(row.result).item.id) : null;
  }
  execute(commandId: string, scope: string): CalendarMutationReceipt {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM calendar_commands WHERE id=? AND scope_id=?').get(commandId, scope) as { payload: string; result: string | null } | undefined;
      if (!row) throw new CalendarError('CALENDAR_COMMAND_NOT_FOUND', 404);
      if (row.result) return { ...JSON.parse(row.result), replayed: true };
      const command: CalendarAuthorizedCommand = JSON.parse(row.payload), action: CalendarCommandAction = command.action;
      if (action.kind === 'update' && this.item(action.itemId).type === 'perso') throw new CalendarError('CALENDAR_PERSONAL_READ_ONLY', 403);
      const item = action.kind === 'create'
        ? this.createInTransaction({ requestId: commandId, ...action }, 'planned', this.provenance('Demandé par Owner', { ...command, human: true, active: false }, commandId), 'owner', 'owner')
        : this.updateInTransaction(action.itemId, { requestId: commandId, ...action }, commandId);
      const result = { commandId, replayed: false, item };
      command.executedAt = this.clock().toISOString();
      this.db.prepare('UPDATE calendar_commands SET payload=?,result=? WHERE id=?').run(JSON.stringify(command), JSON.stringify(result), commandId); return result;
    });
  }
  /** Claim before notifying: a crash can lose a notification, but can never cause a duplicate. */
  claimReminders(at: Date, recover = false): CalendarReminder[] {
    return this.transaction(() => {
      const day = parisDay(at), claimed: CalendarReminder[] = [];
      let agents = (this.db.prepare('SELECT COUNT(*) AS n FROM calendar_reminders WHERE agent_day=?').get(day) as { n: number }).n;
      for (const reminder of this.reminders().filter(r => r.state === 'pending' && Date.parse(r.at) <= at.getTime())) {
        const missed = recover || at.getTime() - Date.parse(reminder.at) > 60_000;
        const limited = !missed && reminder.requestedBy === 'agent' && agents >= 3;
        const state = missed ? 'missed' : limited ? 'limited' : 'failed';
        this.db.prepare('UPDATE calendar_reminders SET state=?,attempted_at=?,agent_day=? WHERE id=? AND state=\'pending\'').run(
          state, missed || limited ? null : at.toISOString(), !missed && !limited && reminder.requestedBy === 'agent' ? day : null, reminder.id);
        if (!missed && !limited) { claimed.push(reminder); if (reminder.requestedBy === 'agent') agents++; }
      }
      return claimed;
    });
  }
  delivered(id: string, at: Date) { this.db.prepare("UPDATE calendar_reminders SET state='delivered',delivered_at=? WHERE id=? AND state='failed' AND attempted_at IS NOT NULL").run(at.toISOString(), id); }
}
