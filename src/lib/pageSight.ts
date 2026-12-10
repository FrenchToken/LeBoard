import { useEffect } from 'react';
import { domToCanvas } from 'modern-screenshot';
import { subscribeStream } from './sharedStream';
import { SIGHT_IMAGE_SIDE, SIGHT_JPEG_BYTES, SIGHT_TREE_CHARS, untrustedSurface, withheld, type PageCapture, type SightReply, type SightRequest, type Untrusted } from '../../shared/page-sight';
import { isCareerText } from '../../shared/private-text';

/*
 * The tab's half of page sight. The server sends a request on its own stream;
 * the tab answers with a screenshot, the accessibility tree, or a pointer.
 * The assistant panel itself is never captured, and typed text is blanked.
 * A page that shows mail or outside web content answers with a refusal only.
 */

const REF = 'data-mb-ref';
const SKIP = '#companion, [data-mb-sight-skip]';
const here = () => window.location.pathname + window.location.search + window.location.hash;

/** The route's verdict, else a marker the page set on outside content it shows. */
export function untrustedHere(doc: Document = document, location = here()): Untrusted | null {
  const byRoute = untrustedSurface(location);
  if (byRoute) return byRoute;
  const marked = doc.querySelector('[data-mb-untrusted]')?.getAttribute('data-mb-untrusted');
  return marked === 'mail' ? 'mail' : marked ? 'external' : null;
}

/* ───────────── The tree ───────────── */

const IMPLICIT: Record<string, string> = {
  a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading',
  h5: 'heading', h6: 'heading', nav: 'navigation', main: 'main', aside: 'complementary', header: 'banner', footer: 'contentinfo',
  form: 'form', ul: 'list', ol: 'list', li: 'listitem', table: 'table', tr: 'row', th: 'columnheader', td: 'cell', img: 'img',
  dialog: 'dialog', summary: 'button', details: 'group', label: 'label', p: 'paragraph', article: 'article', section: 'region',
};
const INPUT: Record<string, string> = { checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button', search: 'searchbox' };
/** Roles worth a line even without a name. */
const STRUCTURE = new Set(['navigation', 'main', 'complementary', 'dialog', 'list', 'table', 'form', 'region', 'tablist', 'menu', 'toolbar', 'grid', 'tree']);
const INTERACTIVE = new Set(['link', 'button', 'combobox', 'textbox', 'searchbox', 'checkbox', 'radio', 'slider', 'tab', 'menuitem', 'option', 'switch', 'treeitem']);
const TEXT_ROLES = new Set(['heading', 'paragraph', 'listitem', 'cell', 'columnheader', 'label', 'img', 'status', 'alert']);

function roleOf(element: Element): string | null {
  const explicit = element.getAttribute('role')?.split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = element.tagName.toLowerCase();
  if (tag === 'input') return INPUT[(element as HTMLInputElement).type] ?? 'textbox';
  if (tag === 'a' && !element.hasAttribute('href')) return null;
  if (tag === 'section' && !element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby')) return null;
  return IMPLICIT[tag] ?? null;
}

const squash = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The accessible name, short. A text field's typed value is never read. */
function nameOf(element: Element, role: string): string {
  const label = element.getAttribute('aria-label');
  if (label) return squash(label, 100);
  const by = element.getAttribute('aria-labelledby');
  if (by) {
    const text = by.split(/\s+/).map(id => element.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
    if (text.trim()) return squash(text, 100);
  }
  if (element instanceof HTMLImageElement) return squash(element.alt, 100);
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
    const id = element.id;
    const label = id ? element.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent : null;
    return squash(label || element.getAttribute('placeholder') || element.getAttribute('title') || '', 100);
  }
  const text = squash(element.textContent ?? '', role === 'paragraph' || role === 'listitem' || role === 'cell' ? 160 : 100);
  return text || squash(element.getAttribute('title') ?? '', 100);
}

function statesOf(element: Element, role: string): string[] {
  const states: string[] = [];
  const aria = (name: string) => element.getAttribute(`aria-${name}`);
  if (role === 'heading') states.push(`level=${aria('level') ?? element.tagName.slice(1)}`);
  if (aria('current') && aria('current') !== 'false') states.push('current');
  if (aria('selected') === 'true') states.push('selected');
  if (aria('expanded')) states.push(aria('expanded') === 'true' ? 'expanded' : 'collapsed');
  if (aria('pressed') === 'true') states.push('pressed');
  const checked = element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio') ? element.checked : aria('checked') === 'true';
  if (checked) states.push('checked');
  if ((element as HTMLButtonElement).disabled || aria('disabled') === 'true') states.push('disabled');
  if (element instanceof HTMLDetailsElement) states.push(element.open ? 'open' : 'closed');
  if (element instanceof HTMLAnchorElement) {
    const href = element.getAttribute('href') ?? '';
    if (href.startsWith('/')) states.push(`href=${squash(href, 80)}`);
  }
  if (role === 'textbox' || role === 'searchbox') {
    const value = (element as HTMLInputElement | HTMLTextAreaElement).value ?? '';
    if (value) states.push('has text');
  }
  return states;
}

function hidden(element: Element): boolean {
  if (element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('hidden') || element.hasAttribute('inert')) return true;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return Boolean(style && (style.display === 'none' || style.visibility === 'hidden'));
}

/**
 * One line per element worth naming, indented by nesting, each with a number
 * the assistant can point at: `[12] button "Send"`. The numbers are set on the
 * elements, so a later screenshot or pointer finds the same one.
 */
export function pageTree(root: Element = document.body, max = SIGHT_TREE_CHARS): { text: string; count: number; truncated: boolean } {
  root.ownerDocument.querySelectorAll(`[${REF}]`).forEach(element => element.removeAttribute(REF));
  const lines: string[] = [];
  let count = 0, size = 0, truncated = false;
  const walk = (element: Element, depth: number) => {
    if (truncated || element.matches(SKIP) || hidden(element)) return;
    const role = roleOf(element);
    let next = depth;
    if (role) {
      const name = nameOf(element, role);
      const worth = INTERACTIVE.has(role) || STRUCTURE.has(role) || (TEXT_ROLES.has(role) && name);
      if (worth) {
        count += 1;
        element.setAttribute(REF, String(count));
        const states = statesOf(element, role);
        const line = `${'  '.repeat(depth)}[${count}] ${role}${name ? ` ${JSON.stringify(name)}` : ''}${states.length ? ` (${states.join(', ')})` : ''}`;
        if (size + line.length + 1 > max) { truncated = true; return; }
        lines.push(line); size += line.length + 1; next = depth + 1;
        // A paragraph's or a heading's text is already in its line.
        if (role === 'paragraph' || role === 'heading' || role === 'img') return;
      }
    }
    for (const child of element.children) walk(child, next);
  };
  walk(root, 0);
  return { text: lines.join('\n'), count, truncated };
}

/* ───────────── Screenshot and pointer ───────────── */

const byNumber = (element: number) => document.querySelector<HTMLElement>(`[${REF}="${element}"]`);

/** Encode within both limits. Large captures shrink until the JPEG fits. */
export async function fitScreenshot(source: HTMLCanvasElement, makeCanvas = () => document.createElement('canvas')): Promise<NonNullable<SightReply['image']>> {
  let canvas = source;
  let scale = Math.min(1, SIGHT_IMAGE_SIDE / Math.max(canvas.width, canvas.height));
  for (;;) {
    if (scale < 1) {
      const smaller = makeCanvas();
      smaller.width = Math.max(1, Math.floor(canvas.width * scale));
      smaller.height = Math.max(1, Math.floor(canvas.height * scale));
      const context = smaller.getContext('2d');
      if (!context) throw new Error('SIGHT_CAPTURE_FAILED');
      context.drawImage(canvas, 0, 0, smaller.width, smaller.height);
      canvas = smaller;
    }
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.8));
    if (!blob) throw new Error('SIGHT_CAPTURE_FAILED');
    if (blob.size <= SIGHT_JPEG_BYTES) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { data: btoa(binary), width: canvas.width, height: canvas.height };
    }
    if (canvas.width === 1 && canvas.height === 1) throw new Error('SIGHT_CAPTURE_FAILED');
    scale = Math.min(0.85, Math.sqrt(SIGHT_JPEG_BYTES / blob.size) * 0.9);
  }
}

/** The viewport, or only its main pane on Send. Typed text and the assistant stay out. */
export async function screenshot(element: number | null, mainOnly = false): Promise<{ image: NonNullable<SightReply['image']>; missing: boolean }> {
  const main = mainOnly ? document.getElementById('main') : null;
  if (mainOnly && !main) throw new Error('SIGHT_CAPTURE_FAILED');
  const box = main?.getBoundingClientRect();
  const width = window.innerWidth, height = window.innerHeight;
  const scale = Math.min(1, SIGHT_IMAGE_SIDE / Math.max(width, height));
  const canvas = await domToCanvas(document.documentElement, {
    width, height, scale,
    style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)` },
    backgroundColor: getComputedStyle(document.body).backgroundColor || '#ffffff',
    filter: node => !(node instanceof Element && node.matches(SKIP)),
    // Typed text stays in the tab: drafts and answers are never sent.
    onCloneNode: clone => {
      if (!(clone instanceof Element)) return;
      clone.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]), [contenteditable]:not(.ndoc-flow__text)').forEach(field => {
        (field as HTMLInputElement).value = '';
        field.textContent = '';
        field.removeAttribute('value');
      });
    },
  });
  const target = element === null ? null : byNumber(element);
  if (target) {
    const box = target.getBoundingClientRect(), context = canvas.getContext('2d');
    if (context) {
      const ratio = canvas.width / width;
      context.strokeStyle = '#e5484d'; context.lineWidth = Math.max(2, 3 * ratio);
      context.strokeRect(box.left * ratio - 3, box.top * ratio - 3, box.width * ratio + 6, box.height * ratio + 6);
      context.fillStyle = '#e5484d'; context.font = `bold ${Math.round(14 * ratio + 4)}px system-ui`;
      context.fillText(String(element), Math.max(2, box.left * ratio - 3), Math.max(16, box.top * ratio - 8));
    }
  }
  let pane = canvas;
  if (box) {
    const left = Math.max(0, box.left), top = Math.max(0, box.top);
    const w = Math.min(box.right, width) - left, h = Math.min(box.bottom, height) - top;
    if (w <= 0 || h <= 0) throw new Error('SIGHT_CAPTURE_FAILED');
    const ratio = canvas.width / width;
    pane = document.createElement('canvas');
    pane.width = Math.max(1, Math.floor(w * ratio)); pane.height = Math.max(1, Math.floor(h * ratio));
    const context = pane.getContext('2d');
    if (!context) throw new Error('SIGHT_CAPTURE_FAILED');
    context.drawImage(canvas, left * ratio, top * ratio, w * ratio, h * ratio, 0, 0, pane.width, pane.height);
  }
  return { image: await fitScreenshot(pane), missing: element !== null && !target };
}

/** Injectable tab boundary for send-path tests. Production always uses this window. */
export interface SendCaptureTab {
  url(): string;
  untrusted(): Untrusted | null;
  watch(moved: () => void, untrusted: (reason: Untrusted) => void): () => void;
  capture(): Promise<NonNullable<SightReply['image']>>;
}

const sendingTab: SendCaptureTab = {
  url: () => window.location.href,
  untrusted: () => untrustedHere(),
  capture: async () => (await screenshot(null, true)).image,
  watch: (moved, untrusted) => {
    const events = ['popstate', 'hashchange', 'master-board:navigate'];
    events.forEach(name => window.addEventListener(name, moved));
    const check = () => { const reason = untrustedHere(); if (reason) untrusted(reason); };
    const watch = new MutationObserver(records => {
      // Attribute history also catches outside content that appeared and disappeared in one batch.
      for (const record of records) {
        if (record.oldValue !== null && record.type === 'attributes') untrusted(record.oldValue === 'mail' ? 'mail' : 'external');
        for (const node of record.addedNodes) if (node instanceof Element) {
          const marker = node.matches('[data-mb-untrusted]') ? node : node.querySelector('[data-mb-untrusted]');
          if (marker) untrusted(marker.getAttribute('data-mb-untrusted') === 'mail' ? 'mail' : 'external');
        }
      }
      check();
    });
    watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-mb-untrusted'] });
    return () => { events.forEach(name => window.removeEventListener(name, moved)); check(); watch.disconnect(); };
  },
};

/** Read before clearing the composer. A reload during capture keeps this URL-only receipt. */
export function pageForSend(): PageCapture {
  const title = squash(document.querySelector('#main h1')?.textContent || document.title || 'LeBoard', 250);
  const refused = untrustedHere() ?? (isCareerText(title) ? 'private' : null);
  return withheld({ url: window.location.href, title, at: new Date().toISOString(), notCaptured: refused ?? 'failed' });
}

/** Capture only the sending tab. Navigation, outside content, failure and timeout yield a URL-only message. */
export async function captureForSend(page = pageForSend(), tab: SendCaptureTab = sendingTab, timeoutMs = 5000): Promise<PageCapture> {
  const { image: _image, notCaptured: initial, ...base } = page;
  const refused = tab.untrusted() ?? (initial === 'private' ? 'private' : null);
  if (refused) return withheld({ ...base, notCaptured: refused });
  if (tab.url() !== base.url) return { ...base, notCaptured: 'changed' };
  let moved = false, marked: Untrusted | null = null;
  const stop = tab.watch(() => { moved = true; marked ??= tab.untrusted(); }, reason => { marked ??= reason; });
  let image: PageCapture['image'], timer: ReturnType<typeof setTimeout> | undefined;
  try {
    image = await Promise.race([
      tab.capture(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('SIGHT_CAPTURE_FAILED')), timeoutMs); }),
    ]);
  } catch { /* The message still goes with its frozen URL. */ }
  finally { clearTimeout(timer); stop(); marked ??= tab.untrusted(); }
  if (marked) return withheld({ ...base, notCaptured: marked });
  if (moved || tab.url() !== base.url) return { ...base, notCaptured: 'changed' };
  return image ? { ...base, image } : { ...base, notCaptured: 'failed' };
}

/** Outlines one element on Owner's screen for a few seconds, scrolled into view. */
export function point(element: number): boolean {
  const target = byNumber(element);
  if (!target) return false;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const box = target.getBoundingClientRect();
  const mark = document.createElement('div');
  mark.className = 'sight-point';
  mark.setAttribute('aria-hidden', 'true');
  mark.setAttribute('data-mb-sight-skip', '');
  const place = () => {
    const now = target.getBoundingClientRect();
    Object.assign(mark.style, { top: `${now.top - 4}px`, left: `${now.left - 4}px`, width: `${now.width + 8}px`, height: `${now.height + 8}px` });
  };
  Object.assign(mark.style, { top: `${box.top - 4}px`, left: `${box.left - 4}px`, width: `${box.width + 8}px`, height: `${box.height + 8}px` });
  document.body.append(mark);
  const timer = window.setInterval(place, 100);
  window.setTimeout(() => { window.clearInterval(timer); mark.remove(); }, 4000);
  return true;
}

/* ───────────── The responder ───────────── */

export async function answer(request: SightRequest): Promise<SightReply> {
  const location = here();
  const base: SightReply = { location, visible: document.visibilityState === 'visible', refused: untrustedHere() };
  if (base.refused) return base;
  if (request.kind === 'tree') return { ...base, tree: pageTree() };
  if (request.kind === 'point') return { ...base, missing: request.element === null || !point(request.element) };
  /*
   * The capture takes time. Any move during it (even a round trip back here),
   * or outside content appearing, cancels the image: it may hold that content.
   */
  let moved = false, marked: Untrusted | null = null;
  const onMove = () => { moved = true; };
  const events = ['popstate', 'hashchange', 'master-board:navigate'];
  events.forEach(name => window.addEventListener(name, onMove));
  const watch = new MutationObserver(() => { marked ??= untrustedHere(); });
  watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-mb-untrusted'] });
  let shot: Awaited<ReturnType<typeof screenshot>>;
  try { shot = await screenshot(request.element); } finally {
    events.forEach(name => window.removeEventListener(name, onMove));
    marked ??= untrustedHere(); watch.disconnect();
  }
  const after = here();
  if (marked) return { location: after, visible: base.visible, refused: marked };
  if (moved || after !== location) return { location: after, visible: base.visible, refused: null, changed: true };
  return { ...base, image: shot.image, missing: shot.missing };
}

/** While the Board is open in this tab, it answers the assistant's sight requests. */
export function useSightResponder(enabled: boolean) {
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    // Shared by all Board tabs (lib/sharedStream): every tab still receives each request and answers it, as before.
    return subscribeStream('/api/companion/sight/events', event => {
      if (event.type !== 'message') return;
      let request: SightRequest;
      try { request = JSON.parse(event.data) as SightRequest; } catch { return; }
      void answer(request).catch(() => ({ location: here(), visible: document.visibilityState === 'visible', refused: untrustedHere() } as SightReply))
        .then(reply => fetch(`/api/companion/sight/${encodeURIComponent(request.id)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' }, body: JSON.stringify(reply),
        })).catch(() => {});
    });
  }, [enabled]);
}
