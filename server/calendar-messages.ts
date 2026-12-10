import type { CompanionTurn } from '../shared/companion';
import type { CalendarMessageSource, CalendarVerifiedMessage } from '../shared/calendar';
import type { CompanionStore } from './companion-store';
import type { LocalReference } from './native-sessions';
import type { CalendarStore, CalendarTurn } from './calendar-store';
import { CalendarError, calendarHash } from './calendar-validation';
import { findNativeMessage } from './native-message';
import type { PersonalEvent, PersonalRole } from '../shared/personal-agents';

export class CalendarMessages {
  constructor(readonly store: CalendarStore, private companion: CompanionStore, private reference: (id: string) => Promise<LocalReference | null>) {
    store.db.exec('CREATE TABLE IF NOT EXISTS calendar_prompt_sources(turn_id TEXT PRIMARY KEY,prompt_hash TEXT NOT NULL,coordinates TEXT)');
  }
  recordPrompt(turn: CompanionTurn, prompt: string) {
    if (turn.origin) return;
    this.store.db.prepare('INSERT OR IGNORE INTO calendar_prompt_sources(turn_id,prompt_hash) VALUES(?,?)').run(turn.id, calendarHash(prompt.trim()));
  }
  recordPersonalPrompt(event: PersonalEvent, role: PersonalRole, nativeId: string, prompt: string) {
    if (event.type !== 'human-message' || event.source !== 'human') return;
    const row = this.store.db.prepare("SELECT native_id FROM personal_agents WHERE role=?").get(role) as { native_id: string } | undefined;
    if (row?.native_id !== nativeId) throw new CalendarError('CALENDAR_SOURCE_SESSION_MISMATCH', 403);
    this.store.db.prepare('INSERT OR IGNORE INTO calendar_prompt_sources(turn_id,prompt_hash) VALUES(?,?)').run(`personal:${event.id}`, calendarHash(prompt.trim()));
  }
  async personal(source: CalendarMessageSource, role: PersonalRole, nativeId: string): Promise<{ source: CalendarVerifiedMessage; text: string }> {
    if (source.conversationId !== `claude:${nativeId}`) throw new CalendarError('CALENDAR_SOURCE_OUTSIDE_CONVERSATION', 403);
    const row = this.store.db.prepare('SELECT payload,type,source FROM personal_agent_events WHERE id=? AND role=?').get(source.messageId, role) as { payload: string; type: string; source: string } | undefined;
    if (!row || row.type !== 'human-message' || row.source !== 'human') throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
    const text = JSON.parse(row.payload).payload?.text;
    if (typeof text !== 'string') throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
    const key = `personal:${source.messageId}`;
    const prompt = this.store.db.prepare('SELECT prompt_hash,coordinates FROM calendar_prompt_sources WHERE turn_id=?').get(key) as { prompt_hash: string; coordinates: string | null } | undefined;
    if (!prompt) throw new CalendarError('CALENDAR_NATIVE_SOURCE_PENDING');
    const known = prompt.coordinates ? JSON.parse(prompt.coordinates) : null;
    const record = await this.native('claude', nativeId, { promptHash: prompt.prompt_hash, ...(known ? { id: known.messageId, position: known.sourcePosition ?? undefined } : {}) });
    if (calendarHash(record.text) !== prompt.prompt_hash) throw new CalendarError('CALENDAR_SOURCE_CHANGED');
    this.store.db.prepare('UPDATE calendar_prompt_sources SET coordinates=? WHERE turn_id=?').run(JSON.stringify(record.coordinates), key);
    return { text, source: { ...record.coordinates, conversationId: source.conversationId, author: 'user', contentHash: calendarHash(text) } };
  }
  private async native(provider: 'claude' | 'codex', sessionId: string, select: { id?: string; promptHash?: string; position?: number }) {
    const ref = await this.reference(`${provider}:${sessionId}`);
    if (!ref || ref.session.spawnedBy?.address === 'task-only' || ref.session.spawnedBy?.relation === 'spawn') throw new CalendarError('CALENDAR_SOURCE_UNAVAILABLE', 503);
    return findNativeMessage(ref.path, provider, sessionId, select);
  }
  async resolve(source: CalendarMessageSource, actor: CalendarTurn): Promise<{ source: CalendarVerifiedMessage; text: string }> {
    if (source.conversationId === actor.conversationId) {
      let turn: CompanionTurn; try { turn = this.companion.turn(source.messageId); } catch { throw new CalendarError('CALENDAR_SOURCE_NOT_FOUND', 404); }
      if (turn.conversationId !== actor.conversationId || turn.origin) throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
      const prompt = this.store.db.prepare('SELECT prompt_hash,coordinates FROM calendar_prompt_sources WHERE turn_id=?').get(turn.id) as { prompt_hash: string; coordinates: string | null } | undefined;
      if (!prompt || !turn.nativeId) throw new CalendarError('CALENDAR_NATIVE_SOURCE_PENDING');
      const known = prompt.coordinates ? JSON.parse(prompt.coordinates) : null;
      const record = await this.native(turn.provider, turn.nativeId, known ? { id: known.messageId, position: known.sourcePosition ?? undefined } : { promptHash: prompt.prompt_hash });
      if (calendarHash(record.text) !== prompt.prompt_hash) throw new CalendarError('CALENDAR_SOURCE_CHANGED');
      this.store.db.prepare('UPDATE calendar_prompt_sources SET coordinates=? WHERE turn_id=?').run(JSON.stringify(record.coordinates), turn.id);
      return { text: turn.text, source: { ...record.coordinates, conversationId: source.conversationId, author: 'user', contentHash: calendarHash(turn.text) } };
    }
    const current = this.companion.turn(actor.turnId), selected = current.context?.ref;
    if (selected?.kind !== 'session' || selected.id !== source.conversationId) throw new CalendarError('CALENDAR_SOURCE_OUTSIDE_CONVERSATION', 403);
    const match = source.conversationId.match(/^(claude|codex):([a-f0-9-]{36})$/i);
    if (!match) throw new CalendarError('CALENDAR_SOURCE_UNAVAILABLE', 503);
    const record = await this.native(match[1] as 'claude' | 'codex', match[2], { id: source.messageId });
    return { text: record.text, source: { ...record.coordinates, conversationId: source.conversationId, author: 'user', contentHash: calendarHash(record.text) } };
  }
}
