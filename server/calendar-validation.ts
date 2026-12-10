import { wallTimeInstants } from '../shared/zoned-time';
import { boardTimezone } from '../shared/board-settings';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export class CalendarError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 503 = 409) { super(code); }
}
export const calendarHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);
export const calendarStamp = z.string().datetime({ offset: true });
export const calendarDate = z.union([calendarDay, calendarStamp]);
const id = z.string().min(1).max(1000);
const safeLink = z.string().max(2000).refine(value => {
  if (/^\/(?!\/)/.test(value)) return !/[\\\r\n]/.test(value);
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; }
});
const draftFields = {
  title: z.string().trim().min(1).max(1000), start: calendarDate, end: calendarDate.nullable(), allDay: z.boolean(),
  due: calendarDate.nullable(), type: z.enum(['learn', 'online', 'inperson', 'pro', 'perso']).nullable(), link: safeLink.nullable(),
};
export function validCalendarTimes(item: { start: string; end: string | null; allDay: boolean }) {
  const shape = item.allDay ? calendarDay : calendarStamp;
  return shape.safeParse(item.start).success && (item.end === null || shape.safeParse(item.end).success && Date.parse(item.end) > Date.parse(item.start));
}
export const CalendarDraftSchema = z.object(draftFields).strict().refine(validCalendarTimes, 'CALENDAR_INVALID_INTERVAL');
export const CalendarRemindersSchema = z.array(z.object({ at: calendarStamp }).strict()).max(20)
  .refine(rows => new Set(rows.map(row => Date.parse(row.at))).size === rows.length, 'CALENDAR_DUPLICATE_REMINDER');
export const CalendarCreateSchema = z.object({ requestId: z.string().uuid(), item: CalendarDraftSchema, reminders: CalendarRemindersSchema }).strict();
export const CalendarChangesSchema = z.object({ ...draftFields, state: z.enum(['planned', 'done', 'dropped']) }).partial().strict();
export const CalendarUpdateSchema = z.object({ requestId: z.string().uuid(), expectedRevision: id, changes: CalendarChangesSchema, reminders: CalendarRemindersSchema.optional() }).strict()
  .refine(input => Object.keys(input.changes).length > 0 || input.reminders !== undefined, 'CALENDAR_EMPTY_UPDATE');
export const CalendarActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create'), item: CalendarDraftSchema, reminders: CalendarRemindersSchema }).strict(),
  z.object({ kind: z.literal('update'), itemId: id, expectedRevision: id, changes: CalendarChangesSchema, reminders: CalendarRemindersSchema.optional() }).strict(),
]);
export const CalendarAuthorizeSchema = z.object({ requestId: z.string().uuid(), action: CalendarActionSchema }).strict();
export const CalendarExecuteSchema = z.object({ commandId: z.string().uuid() }).strict();
export const CalendarSuggestionSchema = CalendarCreateSchema.extend({
  provenance: z.object({ messageId: id.nullable(), label: z.string().min(1).max(1000) }).strict(),
}).strict();
export const CalendarGitHubIdentitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project-date'), projectId: id, itemId: id, fieldId: id }).strict(),
  z.object({ kind: z.literal('milestone'), repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/).transform(s => s.toLowerCase()), milestoneNumber: z.number().int().positive() }).strict(),
]);
export const CalendarReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('github'), identity: CalendarGitHubIdentitySchema }).strict(),
  z.object({ kind: z.literal('board'), itemId: id }).strict(),
  z.object({ kind: z.literal('extraction'), extractionId: id, ordinal: z.number().int().positive() }).strict(),
]);
const quote = z.string().trim().min(1).max(500);
export const CalendarCandidateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create'), quote, item: CalendarDraftSchema, reminders: CalendarRemindersSchema }).strict(),
  z.object({ kind: z.literal('reference'), quote, reference: CalendarReferenceSchema }).strict(),
  z.object({ kind: z.literal('change'), quote, reference: CalendarReferenceSchema, expectedRevision: id, item: CalendarDraftSchema, reminders: CalendarRemindersSchema }).strict(),
]);
export const CalendarProposalSchema = z.object({ requestId: z.string().uuid(),
  source: z.object({ conversationId: id, messageId: id }).strict(), events: z.array(CalendarCandidateSchema).max(20) }).strict();
export const CalendarMatchSchema = z.object({ requestId: z.string().uuid(), expectedRevision: id, targetId: id,
  expectedTargetRevision: id, decision: z.enum(['same', 'distinct']) }).strict();
export const CalendarSettingsSchema = z.object({ expectedVersion: z.number().int().positive(), calendars: z.array(z.object({
  id, enabled: z.boolean(), agentAccess: z.enum(['busy', 'titles']),
}).strict()).max(500) }).strict().refine(input => new Set(input.calendars.map(c => c.id)).size === input.calendars.length, 'CALENDAR_DUPLICATE_ID');
export const CalendarRangeSchema = z.object({ from: calendarStamp, to: calendarStamp }).strict().refine(input => {
  const span = Date.parse(input.to) - Date.parse(input.from); return span > 0 && span <= 93 * 86400_000;
}, 'CALENDAR_INVALID_RANGE');
export const parisDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() }).format(at);
export const nextDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);

/** Paris wall time to UTC. The first occurrence wins on the autumn transition; skipped times are absent. */
export function parisTime(day: string, time: string): string | null {
  return wallTimeInstants(day, time, boardTimezone())[0] ?? null;
}
export function overlaps(event: { start: string; end: string | null; allDay: boolean }, from: string, to: string) {
  const start = event.allDay ? parisTime(event.start, '00:00') : event.start;
  const end = event.allDay ? parisTime(event.end ?? nextDay(event.start), '00:00') : event.end;
  return start !== null && Date.parse(start) < Date.parse(to) && (end === null ? Date.parse(start) >= Date.parse(from) : Date.parse(end) > Date.parse(from));
}
