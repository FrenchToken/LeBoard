import { open } from 'node:fs/promises';

export const OFFER_TTL_MS = 60_000;
export const OFFER_SWEEP_MS = 15_000;
export const HOOK_CONTEXT_LIMIT = 8_000;
export const HOOK_TAIL_BYTES = 2 * 1024 * 1024;
export const offerMarker = (offerId: string) => `[master-board offer ${offerId}]`;

/** Only complete hook attachment rows count. Quotes in user, assistant or tool messages are not proof. */
export async function hookOfferProof(path: string): Promise<Set<string>> {
  const file = await open(path, 'r');
  try {
    const size = (await file.stat()).size, start = Math.max(0, size - HOOK_TAIL_BYTES);
    const buffer = Buffer.alloc(Math.min(size, HOOK_TAIL_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    if (start > 0) lines.shift();
    const found = new Set<string>();
    for (const line of lines) {
      try {
        const attachment = JSON.parse(line).attachment;
        if (attachment?.type !== 'hook_additional_context' || attachment.hookEvent !== 'PostToolUse' || typeof attachment.content !== 'string') continue;
        for (const marker of attachment.content.matchAll(/^\[master-board offer ([a-f0-9-]{36})\]\r?$/gm)) found.add(marker[1]);
      } catch { /* A partial or unrelated row proves nothing. */ }
    }
    return found;
  } finally { await file.close(); }
}
