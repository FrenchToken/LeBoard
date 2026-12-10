/*
 * Panel adapter: one self-contained, DOM-driven diagram of a source page,
 * driven by its own controller script (not Fig.create). Runs after the panel
 * is in the page and before the source script.
 *
 * - Assumes nothing about how the controller starts: no startup check, no
 *   stand-in data, no rewritten calls. Whatever it draws is what is shown.
 * - Says what went wrong, in the frame, when the panel is missing, a file
 *   doesn't load or a script reports an error (for example a controller that
 *   still reaches for an element of the article that was left out).
 * - Unpins what the source pinned to its page (a sticky step bar): in its own
 *   frame the panel reads top to bottom, with one reading scroll outside.
 * - Lets the frame scroll only when the panel is taller than its declared
 *   maxHeight; otherwise there is no inner scrollbar.
 *
 * Choices made in the panel are exploration inside the frame: nothing is sent
 * to the board or saved as learning.
 */
(function () {
  'use strict';
  var WORDS = {
    en: {
      empty: 'This module has no panel.',
      stopped: 'This panel reported an error and may not respond as authored.',
      file: 'A file of this panel didn’t load:',
    },
    fr: {
      empty: 'Ce module ne contient pas de panneau.',
      stopped: 'Ce panneau a signalé une erreur et peut ne pas répondre comme prévu.',
      file: 'Un fichier de ce panneau ne s’est pas chargé :',
    },
  };
  var board = window.BoardFigure || { lang: document.documentElement.lang || 'en', resize: function () {}, onMeasure: function () {} };
  var words = WORDS[String(board.lang).slice(0, 2)] || WORDS.en;
  var stage = document.querySelector('[data-board-figure]') || document.body;
  var notice = null;

  function say(role, text, detail) {
    if (!notice) {
      notice = document.createElement('p');
      stage.insertBefore(notice, stage.firstChild);
    }
    notice.setAttribute('role', role);
    notice.className = 'bpa-notice' + (role === 'alert' ? ' is-alert' : '');
    notice.textContent = text;
    if (detail) {
      var code = document.createElement('code');
      code.textContent = detail;
      notice.appendChild(document.createTextNode(' '));
      notice.appendChild(code);
    }
    board.resize();
  }

  if (!stage.querySelector('*')) say('alert', words.empty, null);

  window.addEventListener('error', function (event) {
    var element = event.target;
    if (element && element !== window && element.tagName) {
      say('alert', words.file, element.getAttribute('src') || element.getAttribute('href') || element.tagName.toLowerCase());
      return;
    }
    say('alert', words.stopped, String((event.error && event.error.message) || event.message || 'Error'));
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    say('alert', words.stopped, event.reason && event.reason.message ? event.reason.message : String(event.reason));
  });

  /* ── Unpin what the source pinned to its page ── */

  function unpin() {
    var all = stage.querySelectorAll('*');
    for (var i = 0; i < all.length; i += 1) {
      var position = window.getComputedStyle(all[i]).position;
      if (position === 'sticky' || position === 'fixed') all[i].setAttribute('data-board-unpinned', '');
    }
    board.resize();
  }
  document.addEventListener('DOMContentLoaded', unpin);
  window.addEventListener('load', unpin);

  /* ── No inner scrollbar unless the panel is taller than its declared maxHeight ── */

  // Taller than the frame for a moment is normal while the board resizes it; only a height that stays taller scrolls.
  var settle = 0;
  board.onMeasure(function (height) {
    window.clearTimeout(settle);
    if (height <= window.innerHeight + 1) { document.documentElement.classList.remove('bpa-clamped'); return; }
    settle = window.setTimeout(function () {
      document.documentElement.classList.toggle('bpa-clamped', height > window.innerHeight + 1);
    }, 400);
  });
})();
