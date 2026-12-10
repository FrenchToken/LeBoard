/*
 * Board figure SDK (master-board.figure/1 + master-board.theme/1). A figure runs alone in a
 * sandboxed frame. It reads `theme`, `lang` and `boardFigureToken` from its own address,
 * listens for live `{ protocol: 'master-board.theme/1', theme: 'dark' | 'light' }` messages
 * so theme switches never require an iframe reload, and sends its measured height to the parent.
 *
 * Mark the element to measure with `data-board-figure` (else <body> is used),
 * then call `BoardFigure.resize()` after any change that alters its height;
 * size changes are also followed automatically. Opened on its own (no token),
 * the figure works normally and simply sends nothing.
 */
(function () {
  'use strict';
  var params = new URLSearchParams(window.location.search);
  var token = params.get('boardFigureToken') || '';
  var currentTheme = params.get('theme') === 'dark' ? 'dark' : 'light';
  var lang = (params.get('lang') || document.documentElement.lang || 'en').slice(0, 35);
  document.documentElement.dataset.theme = currentTheme;
  document.documentElement.lang = lang;

  var last = 0;
  var queued = false;
  var listeners = [];
  var themeListeners = [];

  function target() {
    return document.querySelector('[data-board-figure]') || document.body;
  }

  function measure() {
    var element = target();
    var style = window.getComputedStyle(document.body);
    return Math.ceil(element.getBoundingClientRect().height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0));
  }

  function send() {
    queued = false;
    var height = measure();
    listeners.forEach(function (listener) { try { listener(height); } catch (error) { /* a listener never stops the report */ } });
    if (!token || window.parent === window) return;
    if (!isFinite(height) || height <= 0 || Math.abs(height - last) < 1) return;
    last = height;
    // The frame's parent origin is not known inside a sandbox: '*' with nothing but a height and this load's token.
    window.parent.postMessage({ protocol: 'master-board.figure/1', type: 'size', token: token, height: height }, '*');
  }

  function resize() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(send);
  }

  function applyTheme(next) {
    if (next !== 'dark' && next !== 'light') return;
    if (next === currentTheme) return;
    currentTheme = next;
    document.documentElement.dataset.theme = currentTheme;
    themeListeners.forEach(function (listener) { try { listener(currentTheme); } catch (error) { /* ignore */ } });
    resize();
  }

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.protocol === 'master-board.theme/1') {
      applyTheme(data.theme);
    } else if (data.protocol === 'master-board.figure/1' && data.type === 'theme') {
      if (!token || !data.token || data.token === token) applyTheme(data.theme);
    }
  });

  var api = {
    get theme() { return currentTheme; },
    lang: lang,
    resize: resize,
    /** Called with each measured height (used by adapters, e.g. to allow scrolling only when the board clamps the frame). */
    onMeasure: function (listener) { if (typeof listener === 'function') listeners.push(listener); },
    /** Called when the host toggles theme via master-board.theme/1 postMessage. */
    onTheme: function (listener) { if (typeof listener === 'function') themeListeners.push(listener); },
  };
  window.BoardFigure = Object.freeze(api);

  function start() {
    if ('ResizeObserver' in window) new ResizeObserver(resize).observe(target());
    resize();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.addEventListener('load', resize);
  window.addEventListener('resize', resize);
})();
