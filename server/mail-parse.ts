import type { MailContent, MailSettings } from './mail-store';

/** What a provider returns, reduced to one shape. Mail text is data: nothing here acts on it. */
export interface ParsedMail {
  providerId: string; receivedAt: number; receivedAtMs?: number; unread: boolean; content: MailContent;
  /** Facts for the rules, taken from the receiving provider only. */
  senderDomainVerified: string | null; bulk: boolean; webLink: string | null;
}

const MAX_BODY = 1_000_000, MAX_DEPTH = 12;
type Json = Record<string, any>;

const decode = (value: string) => Buffer.from(value, 'base64url').subarray(0, MAX_BODY).toString();
const headerOf = (headers: Json[], name: string): string => headers.find(h => String(h.name ?? '').toLowerCase() === name)?.value ?? '';

function walk(part: Json, depth: number, found: { text: string | null; html: string | null }) {
  if (depth >= MAX_DEPTH) return;
  const mime = String(part.mimeType ?? '').toLowerCase();
  // An attachment stops the walk: nothing inside it, however deep, may count as the mail's text.
  const disposition = headerOf(part.headers ?? [], 'content-disposition').toLowerCase();
  if (part.filename || disposition.startsWith('attachment') || mime === 'message/rfc822') return;
  if (typeof part.body?.data === 'string') {
    if (mime === 'text/plain' && found.text === null) found.text = decode(part.body.data);
    if (mime === 'text/html' && found.html === null) found.html = decode(part.body.data);
  }
  for (const child of Array.isArray(part.parts) ? part.parts : []) walk(child, depth + 1, found);
}

/** The bare lowercase address from a From line. Display names never count. */
export function addressOf(from: string) {
  return (from.split('<').at(-1) ?? from).replaceAll('>', '').trim().toLowerCase();
}

/** The domain from the From address, in plain ASCII. A lookalike in another alphabet matches nothing. */
export function domainOf(from: string): string | null {
  const address = addressOf(from), at = address.lastIndexOf('@');
  if (at < 0) return null;
  const domain = address.slice(at + 1);
  return /^[a-z0-9.-]+$/.test(domain) ? domain : null;
}

/** True when a dmarc=pass result names exactly this domain, field by field. */
const dmarcPasses = (specs: string[], domain: string) => specs.some(spec => {
  const words = spec.trim().split(/\s+/);
  return words[0] === 'dmarc=pass' && words.includes(`header.from=${domain}`);
});

/** Google adds its own result as the topmost header. Any lower one, or one in the body, comes from the sender side and counts for nothing. */
export function gmailVerifiedDomain(headers: Json[], from: string): string | null {
  const top = headerOf(headers, 'authentication-results'), domain = domainOf(from);
  if (!top || !domain) return null;
  const specs = top.toLowerCase().split(';').map(spec => spec.trim());
  return specs[0] === 'mx.google.com' && dmarcPasses(specs.slice(1), domain) ? domain : null;
}

/** Microsoft writes its own result first, with no server name or with one of its own hosts. Any other name means it is not Microsoft's. */
export function graphVerifiedDomain(headers: Json[], from: string): string | null {
  const top = headerOf(headers, 'authentication-results'), domain = domainOf(from);
  if (!top || !domain) return null;
  const specs = top.toLowerCase().split(';').map(spec => spec.trim());
  if (!specs[0].includes('=')) {
    if (!specs[0].endsWith('.outlook.com') && !specs[0].endsWith('.microsoft.com')) return null;
    return dmarcPasses(specs.slice(1), domain) ? domain : null;
  }
  return dmarcPasses(specs, domain) ? domain : null;
}

export function parseGmail(message: Json): ParsedMail | null {
  if (typeof message.id !== 'string' || !message.payload) return null;
  const headers: Json[] = message.payload.headers ?? [];
  const found = { text: null as string | null, html: null as string | null };
  walk(message.payload, 0, found);
  const labels: string[] = message.labelIds ?? [], from = headerOf(headers, 'from');
  const bulk = Boolean(headerOf(headers, 'list-unsubscribe')) || ['bulk', 'list', 'junk'].includes(headerOf(headers, 'precedence').toLowerCase())
    || labels.some(label => ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'SPAM'].includes(label));
  return {
    providerId: message.id, receivedAt: Math.floor(Number(message.internalDate ?? 0) / 1000) || 0, receivedAtMs: Number(message.internalDate ?? 0), unread: labels.includes('UNREAD'),
    content: { from, to: headerOf(headers, 'to'), subject: headerOf(headers, 'subject'), snippet: message.snippet ?? '', text: found.text ?? '', html: found.html },
    senderDomainVerified: gmailVerifiedDomain(headers, from), bulk, webLink: null,
  };
}

function graphAddress(value: Json | undefined) {
  const name = value?.emailAddress?.name ?? '', address = value?.emailAddress?.address ?? '';
  return !name || name === address ? address : `${name} <${address}>`;
}

export function parseGraph(message: Json): ParsedMail | null {
  if (typeof message.id !== 'string' || (message.subject === undefined && message.from === undefined)) return null;
  const content = String(message.body?.content ?? '').slice(0, MAX_BODY), isHtml = String(message.body?.contentType ?? '').toLowerCase() === 'html';
  const received = Date.parse(message.receivedDateTime ?? '');
  return {
    providerId: message.id, receivedAt: Number.isNaN(received) ? 0 : Math.floor(received / 1000), receivedAtMs: Number.isNaN(received) ? 0 : received, unread: !(message.isRead ?? true),
    content: { from: graphAddress(message.from), to: (message.toRecipients ?? []).map(graphAddress).join(', '), subject: message.subject ?? '', snippet: message.bodyPreview ?? '', text: isHtml ? '' : content, html: isHtml ? content : null },
    // Focused Inbox's "other" is not proof of a mailing list; it can include security and deadline notices.
    senderDomainVerified: null, bulk: false,
    // The link comes from Microsoft's reply. Only its own Outlook pages may become a button.
    webLink: typeof message.webLink === 'string' && message.webLink.startsWith('https://outlook.') ? message.webLink : null,
  };
}

/** Plain code, no model. A From line can be forged, so a listed sender counts only with the provider's own proof of the domain. */
export function onList(content: MailContent, settings: MailSettings) {
  const domain = content.verifiedDomain;
  if (!domain || domainOf(content.from) !== domain) return false;
  return settings.vip.includes(addressOf(content.from)) || settings.vip.includes(domain);
}
export const isImportant = (content: MailContent, settings: MailSettings) => content.bulk !== true && onList(content, settings);
