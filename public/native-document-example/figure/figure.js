/*
 * Synthetic interactive figure: write changes, crash, recover. Text is set
 * with textContent only; nothing is fetched; nothing leaves the frame except
 * the height, through board-figure.js.
 */
(function () {
  'use strict';
  var WORDS = {
    en: {
      controls: 'Try it', write: 'Write a change', crash: 'Crash', recover: 'Recover', reset: 'Start over',
      log: 'Log (on disk)', pages: 'Pages (on disk)',
      ready: 'Write a few changes, then crash.', written: function (n) { return 'Change #' + n + ' logged; its page will be written later.'; },
      crashed: 'Crash: page writes still in memory are lost.', recovered: function (n) { return 'Recovered: ' + n + ' change(s) redone from the log.'; },
      nothing: 'Nothing to recover.', lost: 'lost', redone: 'redone',
    },
    fr: {
      controls: 'Essayer', write: 'Écrire un changement', crash: 'Panne', recover: 'Reprendre', reset: 'Recommencer',
      log: 'Journal (sur disque)', pages: 'Pages (sur disque)',
      ready: 'Écris quelques changements, puis provoque une panne.', written: function (n) { return 'Changement n°' + n + ' journalisé ; sa page sera écrite plus tard.'; },
      crashed: 'Panne : les écritures de pages encore en mémoire sont perdues.', recovered: function (n) { return 'Reprise : ' + n + ' changement(s) rejoué(s) depuis le journal.'; },
      nothing: 'Rien à reprendre.', lost: 'perdue', redone: 'rejouée',
    },
  };
  var figure = window.BoardFigure || { lang: 'en', resize: function () {} };
  var w = WORDS[String(figure.lang).slice(0, 2)] || WORDS.en;

  var state = { log: [], pages: {}, lost: {}, redone: {}, crashed: false };
  var keys = ['A', 'B', 'C', 'D'];

  function $(selector) { return document.querySelector(selector); }
  function button(action) { return document.querySelector('[data-action="' + action + '"]'); }

  $('#fig-controls').textContent = w.controls;
  button('write').textContent = w.write;
  button('crash').textContent = w.crash;
  button('recover').textContent = w.recover;
  button('reset').textContent = w.reset;
  $('#fig-log-title').textContent = w.log;
  $('#fig-pages-title').textContent = w.pages;

  function status(text, warn) {
    var element = $('#fig-status');
    element.textContent = text;
    element.className = 'fig__status' + (warn ? ' is-warn' : '');
  }

  function render() {
    var log = $('#fig-log');
    var pages = $('#fig-pages');
    log.textContent = '';
    pages.textContent = '';
    state.log.forEach(function (entry) {
      var item = document.createElement('li');
      item.textContent = '#' + entry.n + '  ' + entry.key + ' = ' + entry.value;
      log.appendChild(item);
    });
    keys.forEach(function (key) {
      if (!(key in state.pages) && !state.lost[key]) return;
      var item = document.createElement('li');
      if (state.lost[key]) { item.className = 'is-lost'; item.textContent = key + ' = ' + state.lost[key] + ' (' + w.lost + ')'; }
      else { item.className = state.redone[key] ? 'is-redone' : ''; item.textContent = key + ' = ' + state.pages[key] + (state.redone[key] ? ' (' + w.redone + ')' : ''); }
      pages.appendChild(item);
    });
    // One change per page keeps the replay easy to follow.
    button('write').disabled = state.crashed || state.log.length >= keys.length;
    button('crash').disabled = state.crashed || state.log.length === 0;
    button('recover').disabled = !state.crashed;
    figure.resize();
  }

  button('write').addEventListener('click', function () {
    var n = state.log.length + 1;
    var key = keys[(n - 1) % keys.length];
    var value = 10 * n + Math.floor(Math.random() * 9);
    state.log.push({ n: n, key: key, value: value });
    // Every other page write is still in memory when a crash comes.
    if (n % 2 === 1) state.pages[key] = value;
    else state.pending = (state.pending || []).concat([{ key: key, value: value }]);
    state.redone = {};
    status(w.written(n));
    render();
  });

  button('crash').addEventListener('click', function () {
    state.crashed = true;
    (state.pending || []).forEach(function (write) { state.lost[write.key] = write.value; });
    state.pending = [];
    status(w.crashed, true);
    render();
  });

  button('recover').addEventListener('click', function () {
    var count = 0;
    state.log.forEach(function (entry) {
      if (state.pages[entry.key] !== entry.value) { state.pages[entry.key] = entry.value; state.redone[entry.key] = true; count += 1; }
    });
    state.lost = {};
    state.crashed = false;
    status(count ? w.recovered(count) : w.nothing);
    render();
  });

  button('reset').addEventListener('click', function () {
    state = { log: [], pages: {}, lost: {}, redone: {}, crashed: false };
    status(w.ready);
    render();
  });

  status(w.ready);
  render();
})();
