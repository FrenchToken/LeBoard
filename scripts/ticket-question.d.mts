import type { QuestionDocument } from '../shared/attention';
export class TicketCardError extends Error {}
export const ticketFields: Record<string, unknown> & { parts: { type: 'array'; minItems: 2; maxItems: 8; description: string; items: Record<string, unknown> } };
export const ticketTool: { name: string; description: string; inputSchema: { type: 'object'; properties: Record<string, any>; required: string[]; additionalProperties: false } };
export function ticketDocument(raw: unknown): QuestionDocument;
export function isTicketCard(doc: unknown): boolean;
export function isLegacyTicketCard(doc: unknown): boolean;
