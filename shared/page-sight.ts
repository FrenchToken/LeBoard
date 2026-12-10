/*
 * Page sight: the side assistant looks at the page Owner is on, by itself.
 * The server asks the open Board tab for a screenshot, the accessibility tree,
 * or to point at one element; the tab answers. The assistant holds a shell, so
 * a page that shows mail or outside web content is never sent to it.
 */

export type SightKind = 'screenshot' | 'tree' | 'point';
export type Untrusted = 'mail' | 'external';

/** Longest side of a screenshot, in pixels. */
export const SIGHT_IMAGE_SIDE = 1280;
/** Largest JPEG the server accepts from a tab (bytes, before base64). */
export const SIGHT_JPEG_BYTES = 900_000;
/** Largest tree the server passes on, in characters. */
export const SIGHT_TREE_CHARS = 40_000;

/** Frozen in the sending tab. The image belongs to this message, even after navigation. */
export interface PageCapture {
  url: string;
  title: string;
  at: string;
  image?: NonNullable<SightReply['image']>;
  notCaptured?: Untrusted | 'changed' | 'failed' | 'private';
}

/** One request from the server to the tabs that show this assistant chat. */
export interface SightRequest {
  id: string;
  conversationId: string;
  kind: SightKind;
  /** A number from the last page tree, for a marked screenshot or a point. */
  element: number | null;
}

/** A tab's answer. `refused` is the tab's own check; the server checks `location` again. */
export interface SightReply {
  /** Path, query and hash the tab is on. */
  location: string;
  visible: boolean;
  refused: Untrusted | null;
  /** Base64 JPEG without the data: prefix. */
  image?: { data: string; width: number; height: number };
  tree?: { text: string; count: number; truncated: boolean };
  /** The page changed while the screenshot was taken: no image is sent. */
  changed?: boolean;
  /** The element number was not on the page (an older tree). */
  missing?: boolean;
}

/**
 * Pages whose content comes from outside the Board: mail, the morning news,
 * and declared external sources (Learn sources, course lessons). Decided from
 * the address alone, so the server can check it without trusting the tab.
 */
export function untrustedSurface(location: string): Untrusted | null {
  let url: URL;
  try { url = new URL(location, 'http://board.local'); } catch { return 'external'; }
  const parts = url.pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
  const [first] = parts;
  if (first === 'mail' || (first === 'inbox' && url.searchParams.get('tab') === 'mail')) return 'mail';
  if (first === 'matin') return 'external';
  if (first === 'apprendre' && parts[1] === 'sources' && parts.length > 2) return 'external';
  // `/cours/:course/:lesson`: a lesson is declared external material.
  if ((first === 'cours' || first === 'courses') && parts.length > 2) return 'external';
  return null;
}

/**
 * A refused page says only what kind of page it was. Its title and query could name a mail subject or a private
 * page (Sol review, PR 121), so neither leaves: a generic title and the bare path.
 */
export const REFUSED_TITLE = { mail: 'Mail', external: 'Outside page', private: 'Private page' } as const;
export function withheld<T extends { url: string; title: string; notCaptured?: PageCapture["notCaptured"] }>(page: T): T {
  const kind = page.notCaptured as keyof typeof REFUSED_TITLE | undefined;
  if (!kind || !(kind in REFUSED_TITLE)) return page;
  let url = page.url;
  try { const u = new URL(page.url); url = `${u.origin}${u.pathname}`; } catch { /* the schema rejects a bad URL */ }
  return { ...page, title: REFUSED_TITLE[kind], url };
}
