import { open } from 'node:fs/promises';
import { z } from 'zod';
import type { NativeMessageCoordinates } from '../shared/native-message';
import { CalendarError, calendarHash } from './calendar-validation';
import { projectTranscriptRow, visibleText } from './transcript';

export const NativeCoordinatesSchema = z.object({ provider: z.enum(['claude', 'codex']), sessionId: z.string().uuid(), messageId: z.string().min(1).max(1000),
  messageIdKind: z.enum(['native', 'source-position-hash']), sourcePosition: z.number().int().nonnegative().nullable(), at: z.string().datetime({ offset: true }),
}).strict().refine(s => s.messageIdKind === 'native' || s.provider === 'codex' && s.sourcePosition !== null && s.messageId === `sha256:${calendarHash([s.provider, s.sessionId, s.at, s.sourcePosition])}`, 'NATIVE_MESSAGE_IDENTITY_INVALID');

export function nativeCoordinates(provider: 'claude' | 'codex', sessionId: string, row: any, offset: number): NativeMessageCoordinates {
  const at = row.timestamp ?? row.payload?.timestamp;
  const native = row.uuid ?? row.message?.uuid ?? (row.type === 'response_item' && row.payload?.type === 'message' ? row.payload.id : null);
  if (provider === 'claude' && (typeof native !== 'string' || !native)) throw new CalendarError('CALENDAR_NATIVE_ID_MISSING', 409);
  const value = { provider, sessionId, at, sourcePosition: offset, messageIdKind: native ? 'native' : 'source-position-hash',
    messageId: native ?? `sha256:${calendarHash([provider, sessionId, at, offset])}` };
  return NativeCoordinatesSchema.parse(value) as NativeMessageCoordinates;
}

/** Bounded native lookup. The caller supplies an already scoped, server-resolved path, never an arbitrary tool argument. */
export async function findNativeMessage(path: string, provider: 'claude' | 'codex', sessionId: string, select: { id?: string; promptHash?: string; position?: number }) {
  const handle = await open(path, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new CalendarError('CALENDAR_SOURCE_UNAVAILABLE', 503);
    if (select.position !== undefined && (!Number.isSafeInteger(select.position) || select.position < 0 || select.position >= before.size)) throw new CalendarError('CALENDAR_SOURCE_CHANGED');
    const start = select.position ?? Math.max(0, before.size - 12 * 1024 * 1024);
    const bytes = Buffer.alloc(Math.min(before.size - start, 12 * 1024 * 1024));
    if (select.position && start > 0) { const separator = Buffer.alloc(1); await handle.read(separator, 0, 1, start - 1); if (separator[0] !== 10) throw new CalendarError('CALENDAR_SOURCE_CHANGED'); }
    await handle.read(bytes, 0, bytes.length, start);
    let offset = select.position === undefined && start > 0 ? bytes.indexOf(10) + 1 : 0;
    const matches: { coordinates: NativeMessageCoordinates; text: string; role: string }[] = [];
    while (offset >= 0 && offset < bytes.length) {
      const end = bytes.indexOf(10, offset); if (end < 0) break;
      if (end - offset <= 8 * 1024 * 1024) {
        let row: any; try { row = JSON.parse(bytes.subarray(offset, end).toString('utf8')); } catch { row = null; }
        if (row) {
          let coordinates: NativeMessageCoordinates | null = null;
          try { coordinates = nativeCoordinates(provider, sessionId, row, start + offset); } catch { /* Non-message records carry no source identity. */ }
          const projected = projectTranscriptRow(provider, row, `record:${start + offset}`, false);
          const body = visibleText(provider === 'claude' ? row.message?.content : row.payload?.content);
          const injected = /^\s*(?:\[MASTER_BOARD(?:_|\b)|\[Master Board\b|<board-page\b|<earlier-chat\b|<task-notification>|<system-reminder>|<environment_context>)/i.test(body);
          const ownedHumanTransport = Boolean(select.promptHash && calendarHash(body) === select.promptHash && (provider === 'claude' ? row.message?.role === 'user' || row.type === 'user' : row.payload?.role === 'user'));
          if (coordinates && (projected.length || ownedHumanTransport) && (select.id && [coordinates.messageId, `record:${start + offset}`].includes(select.id) || ownedHumanTransport)) {
            if (row.sessionId && row.sessionId !== sessionId) throw new CalendarError('CALENDAR_SOURCE_SESSION_MISMATCH', 403);
            matches.push({ coordinates, text: ownedHumanTransport ? body : projected[0].text, role: ownedHumanTransport ? 'user' : injected ? 'system' : projected[0].role });
          }
        }
      }
      offset = end + 1;
      if (select.position !== undefined) break;
    }
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || after.size < before.size || after.mtimeMs !== before.mtimeMs && after.size === before.size) throw new CalendarError('CALENDAR_SOURCE_CHANGED');
    if (matches.length !== 1) throw new CalendarError(matches.length ? 'CALENDAR_SOURCE_AMBIGUOUS' : 'CALENDAR_NATIVE_SOURCE_PENDING', 409);
    if (matches[0].role !== 'user') throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
    return matches[0];
  } finally { await handle.close(); }
}
