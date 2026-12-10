import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SIGHT_IMAGE_SIDE, SIGHT_JPEG_BYTES, SIGHT_TREE_CHARS, untrustedSurface, type SightKind, type SightReply, type SightRequest } from '../shared/page-sight';

/*
 * Page sight, server half. The assistant's tool call becomes one request on
 * the tabs' stream; the first visible tab's answer wins (any tab's after a
 * short wait). The server checks the address again: a mail or external page
 * is refused here even if a tab sent pixels.
 */

export class SightError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const ReplySchema = z.object({
  location: z.string().max(4000),
  visible: z.boolean(),
  refused: z.enum(['mail', 'external']).nullable(),
  image: z.object({ data: z.string().max(Math.ceil(SIGHT_JPEG_BYTES * 4 / 3) + 8).regex(/^[A-Za-z0-9+/]*={0,2}$/), width: z.number().int().min(1).max(SIGHT_IMAGE_SIDE), height: z.number().int().min(1).max(SIGHT_IMAGE_SIDE) }).strict().optional(),
  tree: z.object({ text: z.string().max(SIGHT_TREE_CHARS), count: z.number().int().min(0), truncated: z.boolean() }).strict().optional(),
  missing: z.boolean().optional(),
  changed: z.boolean().optional(),
}).strict();

/** The body a tab may post: a JPEG in base64 plus a little JSON. */
export const SIGHT_BODY_MAX = Math.ceil(SIGHT_JPEG_BYTES * 4 / 3) + 64_000;

type Waiting = { kind: SightKind; best: SightReply | null; settle: (reply: SightReply | null) => void; timer: ReturnType<typeof setTimeout> | null };

/** What a tool gets back: MCP content blocks. */
export interface SightResult { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/jpeg' })[]; isError?: boolean }

const REFUSAL = {
  mail: 'Refused: the page Owner is on shows mail. Screenshots and the page tree stay off on mail pages, because this assistant holds a shell. Ask Owner in words, or ask him to move to another page.',
  external: 'Refused: the page Owner is on shows outside web content (news, an external source or a lesson). Screenshots and the page tree stay off there, because this assistant holds a shell. Ask Owner in words, or ask him to move to another page.',
} as const;

export class PageSight {
  private tabs = new Set<(request: SightRequest) => void>();
  private waiting = new Map<string, Waiting>();
  constructor(private timeouts = { first: 10_000, visible: 1_500 }) {}

  /** A tab's stream. Returns the unsubscribe. */
  subscribe(listener: (request: SightRequest) => void) { this.tabs.add(listener); return () => { this.tabs.delete(listener); }; }

  /** One look at the page. Resolves with tool content; refusals and failures come back as `isError` text, never thrown. */
  async look(conversationId: string, kind: SightKind, element: number | null): Promise<SightResult> {
    if (!this.tabs.size) return { isError: true, content: [{ type: 'text', text: 'No Board tab is open, so there is no page to see.' }] };
    const request: SightRequest = { id: randomUUID(), conversationId, kind, element };
    const reply = await new Promise<SightReply | null>(settle => {
      const entry: Waiting = { kind, best: null, settle, timer: null };
      this.waiting.set(request.id, entry);
      entry.timer = setTimeout(() => this.close(request.id), this.timeouts.first);
      for (const tab of this.tabs) tab(request);
    });
    return this.result(kind, element, reply);
  }

  /** A tab's answer. Unknown or late IDs are ignored. */
  reply(id: string, body: unknown) {
    const entry = this.waiting.get(id);
    if (!entry) return false;
    const parsed = ReplySchema.safeParse(body);
    if (!parsed.success) return false;
    const reply = parsed.data as SightReply;
    // The server's own check: an address that shows mail or outside content never yields content.
    const refused = reply.refused ?? untrustedSurface(reply.location);
    const checked: SightReply = refused ? { location: reply.location, visible: reply.visible, refused } : reply;
    if (entry.kind === 'screenshot' && !checked.refused && !checked.image && !checked.changed) return false;
    // A changed page never carries content, whatever the tab sent.
    if (checked.changed) { delete checked.image; delete checked.tree; }
    if (entry.kind === 'tree' && !checked.refused && !checked.tree) return false;
    if (checked.visible) { this.close(id, checked); return true; }
    // A hidden tab answers only if no visible tab does soon.
    if (!entry.best) {
      entry.best = checked;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this.close(id), this.timeouts.visible);
    }
    return true;
  }

  private close(id: string, reply?: SightReply) {
    const entry = this.waiting.get(id);
    if (!entry) return;
    this.waiting.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    entry.settle(reply ?? entry.best);
  }

  private result(kind: SightKind, element: number | null, reply: SightReply | null): SightResult {
    if (!reply) return { isError: true, content: [{ type: 'text', text: 'No Board tab answered in time. The page may be closed or asleep.' }] };
    if (reply.refused) return { isError: true, content: [{ type: 'text', text: REFUSAL[reply.refused] }] };
    if (reply.changed) return { isError: true, content: [{ type: 'text', text: `The page changed to ${reply.location} while the screenshot was taken, so no image was sent. Call page_screenshot again if you still need it.` }] };
    const where = `Page: ${reply.location}${reply.visible ? '' : ' (tab in the background)'}`;
    const stale = reply.missing ? `\nElement ${element} is not on the page now. Call page_tree again for current numbers.` : '';
    if (kind === 'screenshot') {
      const image = reply.image!;
      return { content: [{ type: 'image', data: image.data, mimeType: 'image/jpeg' }, { type: 'text', text: `${where}\n${image.width}×${image.height} JPEG of the viewport, without the assistant panel.${element !== null && !reply.missing ? ` Element ${element} is outlined in red.` : ''}${stale}` }] };
    }
    if (kind === 'tree') {
      const tree = reply.tree!;
      return { content: [{ type: 'text', text: `${where}\n${tree.count} elements${tree.truncated ? ' (cut at the size limit)' : ''}. Use a number with page_screenshot or page_point.\n\n${tree.text}` }] };
    }
    return reply.missing
      ? { isError: true, content: [{ type: 'text', text: `${where}${stale}` }] }
      : { content: [{ type: 'text', text: `${where}\nElement ${element} is outlined on Owner's screen for 4 seconds.` }] };
  }

  /** Ends every wait at shutdown. */
  stop() { for (const id of [...this.waiting.keys()]) this.close(id); this.tabs.clear(); }
}
