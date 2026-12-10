import type { Page } from 'playwright-core';

/*
 * #349: a reusable layout check. Inside one container, no two visible pieces of text may cover each other, and no text
 * may leave the container sideways (unless a scrolling box inside the container holds it).
 *
 * It reads the boxes of the text itself (a Range per text node, one box per line), not the boxes of the elements: a row
 * may be wider than its text, but two words drawn on top of each other is always a bug. Each box is cut by every
 * ancestor that clips (overflow hidden, an ellipsis), so a clipped title does not count beyond its clip.
 *
 *   const found = await textOverlaps(page, '.ph-tabpanel', { minFont: 14 });
 *   assert.deepEqual(found.overlaps, [], ...);
 *
 * The page-side code is a plain string: the TypeScript loader adds helpers to named functions that do not exist in the
 * page.
 */

export interface TextOverlap { a: string; b: string; area: string }
export interface TextEscape { text: string; side: string; by: number }
export interface TextOverlapResult { texts: number; overlaps: TextOverlap[]; escapes: TextEscape[]; small: string[] }

const PAGE_CHECK = String.raw`(function (args) {
  var root = document.querySelector(args.container);
  if (!root) return { texts: 0, overlaps: [{ a: args.container, b: '', area: 'container not found' }], escapes: [], small: [] };
  var rootBox = root.getBoundingClientRect();
  var snippet = function (text) { return text.replace(/\s+/g, ' ').trim().slice(0, 48); };
  // The nearest class names the place: "text (in .pl-tl__l)".
  var where = function (element) { var node = element.closest('[class]'); return node ? ' (in .' + String(node.className).split(' ')[0] + ')' : ''; };
  var skip = args.ignore.length ? args.ignore.join(',') : null;
  function clipOf(element) {
    var box = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity }, scrollsX = false;
    // Only the clips inside the container count, up to the first box that scrolls: what a scrolling pane hides is out
    // of view, not cut. A box that scrolls sideways (a wide table) still cuts its hidden columns, and holds its text.
    for (var node = element; node && root.contains(node); node = node.parentElement) {
      var style = getComputedStyle(node);
      var scrollX = style.overflowX === 'auto' || style.overflowX === 'scroll', scrollY = style.overflowY === 'auto' || style.overflowY === 'scroll';
      var clipsX = style.overflowX !== 'visible', clipsY = style.overflowY !== 'visible' && !scrollY;
      if (scrollX && node !== root) scrollsX = true;
      if (clipsX || clipsY) {
        var r = node.getBoundingClientRect();
        if (clipsX) { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right); }
        if (clipsY) { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom); }
      }
      if (scrollY) break;
    }
    return { box: box, scrollsX: scrollsX };
  }
  var items = [], escapes = [], small = new Set();
  var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (var node = walker.nextNode(); node; node = walker.nextNode()) {
    var text = node.textContent || '';
    if (!text.trim()) continue;
    var parent = node.parentElement;
    if (!parent || (skip && parent.closest(skip))) continue;
    var style = getComputedStyle(parent);
    // Not drawn: hidden, transparent, or inside a closed <details> (its content keeps boxes but is not painted).
    if (style.visibility !== 'visible' || (parent.checkVisibility && !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))) continue;
    var range = document.createRange();
    range.selectNodeContents(node);
    var clip = clipOf(parent), boxes = [];
    for (var r of range.getClientRects()) {
      var box = { left: Math.max(r.left, clip.box.left), right: Math.min(r.right, clip.box.right), top: Math.max(r.top, clip.box.top), bottom: Math.min(r.bottom, clip.box.bottom) };
      if (box.right - box.left < 1 || box.bottom - box.top < 1) continue;
      boxes.push(box);
      if (!clip.scrollsX && box.right > rootBox.right + 1) escapes.push({ text: snippet(text) + where(parent), side: 'right', by: Math.round(box.right - rootBox.right) });
      if (!clip.scrollsX && box.left < rootBox.left - 1) escapes.push({ text: snippet(text) + where(parent), side: 'left', by: Math.round(rootBox.left - box.left) });
    }
    if (!boxes.length) continue;
    if (parseFloat(style.fontSize) < args.minFont) small.add(snippet(text) + ' (' + style.fontSize + ')');
    items.push({ text: snippet(text) + where(parent), boxes: boxes });
  }
  var overlaps = new Map();
  for (var i = 0; i < items.length; i++) for (var j = i + 1; j < items.length; j++) {
    for (var p of items[i].boxes) for (var q of items[j].boxes) {
      var w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      var h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 2 && h > 0.3 * Math.min(p.bottom - p.top, q.bottom - q.top)) {
        var key = items[i].text + '|' + items[j].text;
        if (!overlaps.has(key)) overlaps.set(key, { a: items[i].text, b: items[j].text,
          area: Math.round(w) + 'x' + Math.round(h) + ' at ' + Math.round(Math.max(p.left, q.left)) + ',' + Math.round(Math.max(p.top, q.top)) });
      }
    }
  }
  var seen = new Set(), uniqueEscapes = escapes.filter(function (e) { var k = e.text + e.side; if (seen.has(k)) return false; seen.add(k); return true; });
  return { texts: items.length, overlaps: Array.from(overlaps.values()).slice(0, 12), escapes: uniqueEscapes.slice(0, 12), small: Array.from(small).slice(0, 12) };
})`;

/**
 * `minFont`: report visible text under this size (px) in `small`. `ignore`: selectors whose text is skipped (for example a
 * screen-reader-only label). Two boxes overlap when they share more than 2 px of width and more than 30 % of the smaller
 * box's height: consecutive lines of a tight title may touch by a pixel, two labels on top of each other share far more.
 */
export async function textOverlaps(page: Page, container: string, options: { minFont?: number; ignore?: string[] } = {}): Promise<TextOverlapResult> {
  const args = { container, minFont: options.minFont ?? 0, ignore: options.ignore ?? [] };
  return page.evaluate(`${PAGE_CHECK}(${JSON.stringify(args)})`) as Promise<TextOverlapResult>;
}
