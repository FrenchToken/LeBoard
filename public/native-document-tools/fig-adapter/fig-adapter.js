/*
 * Figure-only adapter for source pages built with the generic figure kit
 * (Fig.create). Runs after the figure containers are in the page and before
 * any source script.
 *
 * - Shows ONE figure: the one named by <meta name="board-figure-select">.
 * - Keeps every other source figure container in the page, inert and off
 *   screen, so that every source Fig.create call finds its element and
 *   figures that depend on each other keep working. No source call is
 *   filtered, rewritten or stubbed.
 * - Says what went wrong, in the frame, when the selected figure did not
 *   start or a script reported an error. It never pretends a figure works.
 * - Lets the frame scroll only when the module is taller than its declared
 *   maxHeight (the board sizes the frame to the module within its block's
 *   bounds, never to the window); otherwise there is no inner scrollbar.
 *
 * Choices made in a figure (steps, sliders, predictions) are exploration
 * inside the frame: nothing is sent to the board or saved as learning.
 */
(function () {
  'use strict';
  var WORDS = {
    en: {
      missing: 'This figure isn’t in the module: no figure has the id',
      notStarted: 'This figure didn’t start.',
      stopped: 'This figure reported an error and may not respond as authored.',
      elsewhere: 'The source page reported an error outside this figure. This figure started; its controls may still depend on it.',
      file: 'A file of this figure didn’t load:',
    },
    fr: {
      missing: 'Cette figure n’est pas dans le module : aucune figure n’a l’id',
      notStarted: 'Cette figure n’a pas démarré.',
      stopped: 'Cette figure a signalé une erreur et peut ne pas répondre comme prévu.',
      elsewhere: 'La page source a signalé une erreur hors de cette figure. Cette figure a démarré ; ses commandes peuvent encore en dépendre.',
      file: 'Un fichier de cette figure ne s’est pas chargé :',
    },
  };
  var board = window.BoardFigure || { lang: document.documentElement.lang || 'en', resize: function () {}, onMeasure: function () {} };
  var words = WORDS[String(board.lang).slice(0, 2)] || WORDS.en;
  var meta = document.querySelector('meta[name="board-figure-select"]');
  var selected = meta ? (meta.getAttribute('content') || '').trim() : '';
  var stage = document.querySelector('[data-board-figure]') || document.body;
  var started = false;
  var notice = null;
  var errors = [];

  /* ── One figure on stage, the others kept but out of reach ── */

  var target = selected ? document.getElementById(selected) : null;
  var containers = stage.querySelectorAll('.fig[id], figure[id]');
  for (var i = 0; i < containers.length; i += 1) {
    var figure = containers[i];
    if (figure === target || figure.contains(target) || (target && target.contains(figure))) continue;
    figure.setAttribute('inert', '');
    figure.setAttribute('aria-hidden', 'true');
    figure.classList.add('bfa-offstage');
  }
  if (target && stage.contains(target)) target.classList.add('bfa-selected');
  else say('alert', words.missing + ' “' + selected + '”.', null);

  /* ── Honest failures ── */

  function say(role, text, detail) {
    if (!notice) {
      notice = document.createElement('p');
      notice.className = 'bfa-notice';
      stage.insertBefore(notice, stage.firstChild);
    }
    notice.setAttribute('role', role);
    notice.className = 'bfa-notice' + (role === 'alert' ? ' is-alert' : '');
    notice.textContent = text;
    if (detail) {
      var code = document.createElement('code');
      code.textContent = detail;
      notice.appendChild(document.createTextNode(' '));
      notice.appendChild(code);
    }
    board.resize();
  }

  window.addEventListener('error', function (event) {
    // A file that didn't load (image, script, stylesheet) reaches only the capture phase, with the element as its target.
    var element = event.target;
    if (element && element !== window && element.tagName) {
      var source = element.getAttribute('src') || element.getAttribute('href') || element.tagName.toLowerCase();
      errors.push(words.file + ' ' + source);
      say('alert', words.file, source);
      return;
    }
    var message = String((event.error && event.error.message) || event.message || 'Error');
    errors.push(message);
    if (document.readyState !== 'loading') say('alert', words.stopped, message);
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason && event.reason.message ? event.reason.message : String(event.reason);
    errors.push(reason);
    if (document.readyState !== 'loading') say('alert', words.stopped, reason);
  });

  // After every source script ran (parser scripts run before DOMContentLoaded): did the selected figure start?
  document.addEventListener('DOMContentLoaded', function () {
    var figs = window.__figs || [];
    for (var j = 0; j < figs.length; j += 1) if (figs[j] && figs[j].id === selected) started = true;
    if (!target) return;
    if (!started) say('alert', words.notStarted, errors[0] || null);
    else if (errors.length) say('status', words.elsewhere, errors[0]);
  });

  /* ── No inner scrollbar unless the module is taller than its declared maxHeight ── */

  // Taller than the frame for a moment is normal while the board resizes it; only a height that stays taller scrolls.
  var settle = 0;
  board.onMeasure(function (height) {
    window.clearTimeout(settle);
    if (height <= window.innerHeight + 1) { document.documentElement.classList.remove('bfa-clamped'); return; }
    settle = window.setTimeout(function () {
      document.documentElement.classList.toggle('bfa-clamped', height > window.innerHeight + 1);
    }, 400);
  });
})();
