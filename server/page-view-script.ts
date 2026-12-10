/*
 * #312: a page shown as a Board document (the project Audit tab). The Board sizes the frame to the page's height, so
 * the page never scrolls itself: the Board's view scrolls, under the Board's slim sticky bar. This script makes the
 * page behave as if it scrolled in that view:
 *   Board → page  master-board:view         {top, height}  `top`: the page's y at the top of the visible area (under
 *                                                           the bar); `height`: the visible height. Sent on every scroll
 *                                                           and resize of the Board's view.
 *   page → Board  master-board:view-scroll  {top, section?, follow?} scroll the view so the page's y `top` sits under
 *                                                           the bar (a "#section" link, scrollTo, scrollIntoView).
 *                                                           #398: `section` (a link or scrollIntoView to an element)
 *                                                           adds the reader's 16 px of room; `follow`: the same target
 *                                                           moved, followed only if he has not scrolled the view.
 *                                           {by, smooth?}  scrollBy: move the view by exactly `by` px (the value as
 *                                                           the page gave it; the browser rounds once). Also sent
 *                                                           before document mode, from a frame as tall as its page.
 *                                           `aim`          (#398) the request's number; a `follow` names it, and the
 *                                                           Board follows only the target it obeyed.
 *   page → Board  master-board:gesture      {end?}         (#398) his click or key in the page; `end`: his wheel or
 *                                                           touch scroll in the page. The Board obeys a page's request
 *                                                           only within 1 s after his gesture.
 * From the first `master-board:view`, the page is in document mode:
 *   - <html data-board-doc>, and `--board-view-top` / `--board-view-height` on :root;
 *   - its `position: sticky` elements stick under the bar (they become relative and move with `translate`, within
 *     their parent), and its `position: fixed` elements follow the visible area;
 *   - `scrollY`, `pageYOffset`, `innerHeight`, `getBoundingClientRect`, `getClientRects`, a mouse event's `clientY`
 *     and `elementFromPoint` answer as if the page scrolled to `top` in a viewport of `height`, and each view message
 *     fires a `scroll` event: a scroll-spy keeps working;
 *   - a "#id" link, `scrollTo`, `scrollBy` and `scrollIntoView` ask the Board to scroll its view.
 * Before the first message nothing changes: every other frame on the Board keeps today's behaviour, with one
 * exception (#398): in a frame as tall as its page (the reader, the Inbox pane), the page cannot scroll itself, so
 * `scrollBy` sends {by} and the Board moves its view by exactly that much.
 * docs/agent-pages.md "Pages shown as a Board document" is the contract for page authors.
 */

const PAGE_VIEW_JS = String.raw`
(function () {
  var on = false, v = 0, h = 0, stickies = [], fixeds = [], pending = 0, scanning = false;
  var EP = Element.prototype, RP = Range.prototype;
  var rect = EP.getBoundingClientRect, rangeRect = RP.getBoundingClientRect, rects = EP.getClientRects, rangeRects = RP.getClientRects;
  var into = EP.scrollIntoView;
  function real(el) { return rect.call(el); }
  // #398: a relative scroll. In document mode, or in a frame as tall as its page (it cannot scroll itself), the Board
  // moves its view by exactly 'by' px; a page that scrolls itself (a browser tab, a frame shorter than the page) keeps
  // the browser's own scrollBy.
  // #398: his gestures in the page, told to the Board as they happen (before the page's own handlers run): a click or a
  // key starts one; his wheel or touch scroll in the page ends it. The Board moves its view for a page's request
  // (view-scroll, explanation-top) only within 1 s after his gesture, and only if he did nothing on the Board since.
  // A new document starts with no gesture: it tells the Board first, before any of the page's own scripts run, so a
  // gesture made in the document before a reload or a theme change is never inherited.
  var gesturing = false;
  if (parent !== window) parent.postMessage({ type: 'master-board:gesture', end: true, fresh: true }, '*');
  ['pointerdown', 'click', 'keydown'].forEach(function (type) { addEventListener(type, function (event) { if (!event.isTrusted) return; gesturing = true; parent.postMessage({ type: 'master-board:gesture' }, '*'); }, true); });
  ['wheel', 'touchmove'].forEach(function (type) { addEventListener(type, function (event) { if (!event.isTrusted || !gesturing) return; gesturing = false; parent.postMessage({ type: 'master-board:gesture', end: true }, '*'); }, { capture: true, passive: true }); });
  var nativeBy = window.scrollBy;
  function selfScrolls() {
    var se = document.scrollingElement || document.documentElement;
    return se.scrollHeight > se.clientHeight + 1 && getComputedStyle(se).overflowY !== 'hidden';
  }
  function relayBy(a, b) {
    var t = Number(a && typeof a === 'object' ? a.top : b);
    if (!Number.isFinite(t)) return;
    drop();
    parent.postMessage({ type: 'master-board:view-scroll', by: t, smooth: !!(a && typeof a === 'object' && a.behavior === 'smooth') }, '*');
  }
  window.scrollBy = function (a, b) {
    if (on || (parent !== window && !selfScrolls())) return relayBy(a, b);
    return nativeBy.apply(window, arguments);
  };
  function shift(r) { return new DOMRect(r.x, r.y - v, r.width, r.height); }
  function shiftAll(list) { var out = []; for (var i = 0; i < list.length; i++) out.push(shift(list[i])); out.item = function (i) { return out[i] || null; }; return out; }
  function ask(top, section, id) { if (Number.isFinite(top)) parent.postMessage({ type: 'master-board:view-scroll', top: Math.max(0, Math.round(top)), section: section === true, aim: id || 0 }, '*'); }
  // #398: the element a link or scrollIntoView asked for. For 1.5 s the page reads its place every 100 ms; when it
  // moved (a picture loaded above it, a block changed size), the page asks again with "follow". The Board follows only
  // while he has not scrolled its view himself. His wheel, touch or key in the page, or a newer request, ends the watch.
  // Each request has its own number: the Board follows only the target of the request it obeyed (#398).
  var aim = null, aims = 0;
  function drop() { if (aim) clearInterval(aim.timer); aim = null; }
  function askFor(el, place, section) {
    drop();
    var t = place(), watch = { el: el, place: place, top: t, until: performance.now() + 1500, timer: 0, id: ++aims };
    watch.timer = setInterval(function () {
      if (aim !== watch) return;
      if (performance.now() > watch.until || !el.isConnected) { drop(); return; }
      var now = place();
      if (Number.isFinite(now) && Math.abs(now - watch.top) > 1) {
        watch.top = now;
        parent.postMessage({ type: 'master-board:view-scroll', top: Math.max(0, Math.round(now)), section: section === true, follow: true, aim: watch.id }, '*');
      }
    }, 100);
    aim = watch;
    ask(t, section, watch.id);
  }
  function margin(el) { return parseFloat(getComputedStyle(el).scrollMarginTop) || 0; }
  function scrollsInside(el) {
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      var s = getComputedStyle(p).overflowY;
      if ((s === 'auto' || s === 'scroll') && p.scrollHeight > p.clientHeight + 1) return true;
    }
    return false;
  }
  function measure() {
    for (var i = 0; i < stickies.length; i++) {
      var s = stickies[i], r = real(s.el), parentEl = s.el.parentElement;
      s.y = r.top; s.h = r.height + (parseFloat(getComputedStyle(s.el).marginBottom) || 0);
      if (parentEl) { var pr = real(parentEl), pc = getComputedStyle(parentEl); s.limit = pr.bottom - (parseFloat(pc.paddingBottom) || 0) - (parseFloat(pc.borderBottomWidth) || 0); }
      else s.limit = Infinity;
    }
  }
  function apply() {
    for (var i = 0; i < stickies.length; i++) {
      var s = stickies[i], d = Math.max(0, Math.min(v + s.top - s.y, s.limit - (s.y + s.h)));
      s.el.style.translate = d > 0 ? '0 ' + d + 'px' : s.prev;
    }
    for (var j = 0; j < fixeds.length; j++) fixeds[j].el.style.translate = v ? '0 ' + v + 'px' : fixeds[j].prev;
  }
  function scan() {
    pending = 0; scanning = true;
    for (var i = 0; i < stickies.length; i++) { stickies[i].el.removeAttribute('data-board-sticky'); stickies[i].el.style.translate = stickies[i].prev; }
    for (var j = 0; j < fixeds.length; j++) fixeds[j].el.style.translate = fixeds[j].prev;
    stickies = []; fixeds = [];
    var all = document.body ? document.body.getElementsByTagName('*') : [];
    for (var k = 0; k < all.length; k++) {
      var el = all[k], cs = getComputedStyle(el);
      if (cs.position === 'sticky') { var top = parseFloat(cs.top); if (Number.isFinite(top)) stickies.push({ el: el, top: top, prev: el.style.translate }); }
      else if (cs.position === 'fixed') fixeds.push({ el: el, prev: el.style.translate });
    }
    for (var m = 0; m < stickies.length; m++) stickies[m].el.setAttribute('data-board-sticky', '');
    measure(); apply();
    scanning = false;
  }
  function later() { if (on && !scanning && !pending) pending = requestAnimationFrame(scan); }
  function activate() {
    on = true;
    var root = document.documentElement;
    root.setAttribute('data-board-doc', '');
    var style = document.createElement('style');
    style.setAttribute('data-board-doc', '');
    style.textContent = 'html[data-board-doc]{overflow:hidden!important}[data-board-sticky]{position:relative!important;top:auto!important;bottom:auto!important}';
    (document.head || root).appendChild(style);
    EP.getBoundingClientRect = function () { return shift(rect.call(this)); };
    RP.getBoundingClientRect = function () { return shift(rangeRect.call(this)); };
    EP.getClientRects = function () { return shiftAll(rects.call(this)); };
    RP.getClientRects = function () { return shiftAll(rangeRects.call(this)); };
    Object.defineProperty(window, 'scrollY', { configurable: true, get: function () { return v; } });
    Object.defineProperty(window, 'pageYOffset', { configurable: true, get: function () { return v; } });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: function () { return h; } });
    var cy = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'clientY');
    if (cy && cy.get) {
      var y = { configurable: true, get: function () { return cy.get.call(this) - v; } };
      Object.defineProperty(MouseEvent.prototype, 'clientY', y); Object.defineProperty(MouseEvent.prototype, 'y', y);
    }
    if (typeof Touch !== 'undefined') {
      var ty = Object.getOwnPropertyDescriptor(Touch.prototype, 'clientY');
      if (ty && ty.get) Object.defineProperty(Touch.prototype, 'clientY', { configurable: true, get: function () { return ty.get.call(this) - v; } });
    }
    ['elementFromPoint', 'elementsFromPoint', 'caretRangeFromPoint', 'caretPositionFromPoint'].forEach(function (name) {
      var f = Document.prototype[name];
      if (typeof f === 'function') Document.prototype[name] = function (x, yy) { return f.call(this, x, yy + v); };
    });
    function target(a, b) { return a && typeof a === 'object' ? a.top : b; }
    window.scrollTo = window.scroll = function (a, b) { var t = target(a, b); if (t === undefined) return; drop(); ask(Number(t)); };
    EP.scrollIntoView = function (arg) {
      // A list that scrolls inside the page (a long table of contents) keeps its own scroll.
      if (scrollsInside(this)) return into.apply(this, arguments);
      var el = this, r = real(el), block = arg && typeof arg === 'object' ? arg.block || 'start' : arg === false ? 'end' : 'start';
      if (block === 'nearest') { if (r.top >= v && r.bottom <= v + h) return; block = r.top < v ? 'start' : 'end'; }
      askFor(el, function () { var b = real(el); return block === 'center' ? b.top + b.height / 2 - h / 2 : block === 'end' ? b.bottom - h : b.top - margin(el); }, block === 'start');
    };
    // A "#id" link: the Board scrolls its view. The page's own click handlers run first.
    addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var a = event.target instanceof Element && event.target.closest('a[href^="#"]');
      if (!a) return;
      var id = decodeURIComponent(a.getAttribute('href').slice(1));
      var el = id ? document.getElementById(id) || document.getElementsByName(id)[0] : document.body;
      if (!el) return;
      event.preventDefault();
      if (id) askFor(el, function () { return real(el).top - margin(el); }, true); else { drop(); ask(0); }
    });
    ['wheel', 'touchstart', 'keydown'].forEach(function (type) { addEventListener(type, drop, { passive: true }); });
    new MutationObserver(later).observe(document.body || root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
    new ResizeObserver(later).observe(root);
    addEventListener('resize', later);
    scan();
  }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'master-board:view') return;
    var top = Number(event.data.top), height = Number(event.data.height);
    if (!Number.isFinite(top) || !Number.isFinite(height) || height <= 0) return;
    v = Math.max(0, Math.min(top, 1e6)); h = Math.min(height, 1e5);
    var root = document.documentElement;
    root.style.setProperty('--board-view-top', v + 'px');
    if (root.style.getPropertyValue('--board-view-height') !== h + 'px') root.style.setProperty('--board-view-height', h + 'px');
    if (!on) activate(); else apply();
    document.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
})();
`;

export const PAGE_VIEW = `<script>${PAGE_VIEW_JS}</script>`;

/**
 * In document mode a page's `100vh` (and `100dvh`, `100svh`, `100lvh`) is the visible height under the Board's bar,
 * not the frame's height (the whole page): a table of contents capped at `max-height: 100vh` keeps its own scroll.
 */
export function viewHeightUnits(html: string): string {
  return html.replace(/(^|[^\w.-])100(?:d|s|l)?vh\b/g, '$1var(--board-view-height,100vh)');
}
