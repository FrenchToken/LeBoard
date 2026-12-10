/*
 * Starter page logic: a stepper over a small diagram, and one inline answer
 * whose draft is shared with La Régie through artifact-bridge.js.
 *
 * The page only says "saved" after the Board's receipt for exactly the text
 * shown. Sending and review stay in the Board's own panel: the bridge has no
 * way to do either, and this page doesn't try.
 */
(function () {
  'use strict';

  var QUESTION = 'cache-miss-path';       // a question ID registered in artifact.json
  var SAVE_AFTER_MS = 700;

  var STAGES = [
    { id: 'ask', title: 'Ask', node: 'reader', text: 'The reader requests a page. The request carries a key: its method and its address.' },
    { id: 'lookup', title: 'Look up', node: 'cache', text: 'The cache checks whether it holds a fresh copy for that key. On a hit, it answers right away.' },
    { id: 'fetch', title: 'Fetch', node: 'origin', miss: true, text: 'On a miss, the cache forwards the request to the origin and waits for its answer.' },
    { id: 'store', title: 'Store', node: 'cache', miss: true, text: 'The cache keeps the answer with a lifetime, so the next request for the same key can be a hit.' },
    { id: 'answer', title: 'Answer', node: 'reader', text: 'The reader receives the page. On a hit, nothing reached the origin.' },
  ];

  var RESPONSES = {
    responded: 'Your answer was sent from the board’s panel.',
    reviewing: 'A review is running in the board.',
    feedback: 'Feedback is waiting in the board’s panel.',
    'review-failed': 'The review did not finish: see the board’s panel.',
    recorded: 'Recorded in the board.',
  };

  function $(id) { return document.getElementById(id); }

  /* ───── Diagram ───── */

  var view = { path: 'miss', stage: 'ask' };
  var board = null;

  function skipped(stage) { return view.path === 'hit' && stage.miss === true; }
  function indexOf(id) { return STAGES.findIndex(function (stage) { return stage.id === id; }); }

  function step(direction) {
    for (var i = indexOf(view.stage) + direction; i >= 0 && i < STAGES.length; i += direction) {
      if (!skipped(STAGES[i])) return STAGES[i].id;
    }
    return null;
  }

  function show(next, remember) {
    Object.assign(view, next);
    if (skipped(STAGES[indexOf(view.stage)])) view.stage = 'lookup';
    render();
    // A resume marker for this page only (1–120 of [A-Za-z0-9 _.:#-]); the Board never reads it as progress.
    if (remember && board) board.savePosition(view.path + ':' + view.stage);
  }

  function render() {
    var current = STAGES[indexOf(view.stage)];
    document.querySelectorAll('[data-path]').forEach(function (button) {
      button.setAttribute('aria-checked', String(button.dataset.path === view.path));
    });
    document.querySelectorAll('[data-node]').forEach(function (node) {
      node.classList.toggle('is-active', node.dataset.node === current.node);
      node.classList.toggle('is-off', node.dataset.node === 'origin' && view.path === 'hit');
    });
    document.querySelector('[data-wire="origin"]').classList.toggle('is-off', view.path === 'hit');
    document.querySelectorAll('#stages button').forEach(function (button) {
      var stage = STAGES[indexOf(button.dataset.stage)];
      button.disabled = skipped(stage);
      button.title = skipped(stage) ? 'Skipped on a hit' : '';
      if (stage.id === view.stage) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
    $('stage-title').textContent = current.title;
    $('stage-text').textContent = current.text;
    $('prev').disabled = step(-1) === null;
    $('next').disabled = step(1) === null;
  }

  function buildDiagram() {
    var list = $('stages');
    STAGES.forEach(function (stage, index) {
      var item = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.stage = stage.id;
      button.innerHTML = '<span class="stages__n"></span><span class="stages__title"></span>';
      button.firstChild.textContent = String(index + 1);
      button.lastChild.textContent = stage.title;
      button.addEventListener('click', function () { show({ stage: stage.id }, true); });
      item.appendChild(button);
      list.appendChild(item);
    });
    document.querySelectorAll('[data-path]').forEach(function (button) {
      button.addEventListener('click', function () { show({ path: button.dataset.path }, true); });
    });
    $('prev').addEventListener('click', function () { var id = step(-1); if (id) show({ stage: id }, true); });
    $('next').addEventListener('click', function () { var id = step(1); if (id) show({ stage: id }, true); });
    render();
  }

  function restorePosition(marker) {
    var parts = typeof marker === 'string' ? marker.split(':') : [];
    if ((parts[0] === 'hit' || parts[0] === 'miss') && indexOf(parts[1]) !== -1) show({ path: parts[0], stage: parts[1] }, false);
  }

  /* ───── Inline answer ───── */

  var field = $('answer-text');
  var shown = '';        // the Board's saved text this page last displayed
  var sent = null;       // the last text this page sent
  var latest = null;     // the latest draft receipt, for the conflict choice
  var timer;

  function status(text, tone) {
    var line = $('answer-status');
    line.textContent = text;
    line.dataset.tone = tone || 'muted';
  }

  function count() {
    var limit = board ? board.draftLimit : 16000;
    $('answer-count').textContent = field.value.length > limit * 0.9 ? field.value.length + ' / ' + limit : '';
  }

  function savedAt(iso) {
    var date = iso ? new Date(iso) : null;
    return date && !isNaN(date) ? ' · ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  }

  function showConflict(draft) {
    latest = draft;
    $('conflict-text').textContent = draft.text || '(empty)';
    $('conflict').hidden = false;
  }
  function hideConflict() { $('conflict').hidden = true; latest = null; }

  /** Displays the Board's saved text, then bases this page's next draft on it. */
  function adopt(draft) {
    field.value = draft.text;
    shown = draft.text;
    count();
    hideConflict();
    if (board.adoptDraft(QUESTION, draft.version)) status('Showing the board’s saved text' + savedAt(draft.savedAt), 'ok');
    else status('The board’s text is shown, but not confirmed yet. Edit again in a moment.', 'warn');
  }

  function send() {
    window.clearTimeout(timer);
    if (!board || field.value === sent) return;
    if (field.value.length > board.draftLimit) { status('Too long for the board: ' + board.draftLimit + ' characters at most. Not saved.', 'danger'); return; }
    if (board.saveDraft(QUESTION, field.value)) { sent = field.value; status('Saving…'); }
    else status('Not saved: the board did not take this draft.', 'danger');
  }

  function onReceipt(receipt) {
    if (receipt.questionId === null) return;           // a page marker update; this page keeps its own place
    if (receipt.questionId !== QUESTION) return;
    var response = RESPONSES[receipt.response];
    $('answer-response').hidden = !response;
    $('answer-response').textContent = response || '';

    var draft = receipt.draft;
    if (!draft) return;
    var local = field.value;
    switch (draft.status) {
      case 'held':
        if (receipt.reason === 'too-long') status('Too long for the board: ' + board.draftLimit + ' characters at most. Not saved.', 'danger');
        else { showConflict(draft); status('Not saved: the board has text this page had not shown.', 'warn'); }
        return;
      case 'conflict':
        showConflict(draft);
        status('Changed elsewhere: choose which text to keep.', 'warn');
        return;
      case 'error': status('Not saved: the board could not save it. Your text is still here.', 'danger'); return;
      case 'unconfirmed': status('Save not confirmed yet. Your text is still here.', 'warn'); return;
      case 'saving': status('Saving…'); return;
      case 'unsaved': status('Not saved yet'); return;
      case 'none': if (!local) status('Nothing saved yet'); return;
      case 'saved':
        if (draft.text === local) { shown = local; hideConflict(); status('Saved in the board' + savedAt(draft.savedAt), 'ok'); return; }
        if (draft.text === sent) { status('Not saved yet'); return; }       // newer typing here goes next
        if (local === shown) { adopt(draft); return; }                       // untouched here: show the board's text
        showConflict(draft);
        status('The board saved different text. Yours is kept here.', 'warn');
        return;
      default:
        return;
    }
  }

  function wireAnswer() {
    field.addEventListener('input', function () {
      count();
      if (!board) return;
      status('Not saved yet');
      window.clearTimeout(timer);
      timer = window.setTimeout(send, SAVE_AFTER_MS);
    });
    field.addEventListener('blur', send);
    // Selects this question in the Board's panel, where Send and Review live.
    field.addEventListener('focus', function () { if (board) board.focusQuestion(QUESTION); });
    $('use-board').addEventListener('click', function () { if (latest) adopt(latest); });
    $('keep-mine').addEventListener('click', function () {
      // An explicit choice: base this text on the Board's version, then save it over that version.
      if (!latest || !board.adoptDraft(QUESTION, latest.version)) { status('Not saved: try again in a moment.', 'warn'); return; }
      hideConflict();
      sent = null;
      send();
    });
  }

  function connect() {
    if (!window.MasterBoardArtifact) {
      field.disabled = false;
      status('Not connected to the board: this field is not saved.', 'warn');
      return;
    }
    window.MasterBoardArtifact.connect({ timeoutMs: 4000 }).then(function (connected) {
      board = connected;
      board.listen('state', onReceipt);
      board.listen('focus', function (event) {
        if (event.questionId === QUESTION) $('answer-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      var draft = board.drafts[QUESTION];
      field.value = draft ? draft.text : '';
      shown = field.value;
      count();
      field.disabled = false;
      // What the Board restored; "saved" waits for its receipt, which follows the handshake.
      status(draft && draft.version > 0 ? 'Restored from the board' : 'Nothing saved yet');
      restorePosition(board.position);
    }, function () {
      field.disabled = false;
      status('Not connected to the board: this field is not saved.', 'warn');
    });
  }

  buildDiagram();
  wireAnswer();
  connect();
})();
