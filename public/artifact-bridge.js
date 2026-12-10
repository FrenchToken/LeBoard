/*
 * La Régie artifact bridge — author SDK, protocol "master-board.artifact/1".
 *
 * For bridge-aware document pages shown inside La Régie's reader. It
 * synchronizes drafts and a resume position with the Board, and lets the
 * page ask the Board to focus one of its registered questions. That is all:
 * it cannot submit an answer, request a review, launch an agent, open URLs or
 * reach any other Board API. Send and Review stay in the Board's own panel.
 *
 * A page that does not load this script stays a legacy page: the Board shows
 * that its fields are not Board saves. No dependency; no network access.
 *
 *   const board = await MasterBoardArtifact.connect({ timeoutMs: 4000 });
 *   board.features            // { draft, position, focusQuestion, state, submit: false, review: false }
 *   board.questions           // registered question IDs
 *   board.drafts              // { [questionId]: { text, version, savedAt } } as saved by the Board
 *   board.listen('state', receipt => …)   // after the Board saves or a response changes;
 *                                         // { questionId: null, position } when the stored page marker changes
 *   board.position                        // at connect: the page marker the Board holds for this revision, or null
 *   board.listen('focus', ({ questionId }) => …)
 *   board.saveDraft(questionId, text)     // goes through the Board's versioned drafts
 *   board.adoptDraft(questionId, version) // after showing the Board's saved text from a receipt
 *   board.focusQuestion(questionId)
 *   board.savePosition('section-3')       // 1–120 of [A-Za-z0-9 _.:#-]
 *
 * A draft the Board cannot apply comes back as a `state` receipt with
 * `draft.status === 'held'`, the Board's saved text and a `reason`:
 * 'not-seen' (it could replace text this page has not seen) or 'too-long'
 * (over `draftLimit`, 16,000 characters). The page keeps its own text, and
 * its drafts stay based on the version it last showed: a held receipt only
 * reports the Board's version, so that after the page shows that text,
 * adoptDraft(questionId, draft.version) can take it. Nothing is adopted
 * without that call, and never a version the Board has not reported.
 * `draft.status === 'saved'` only ever follows the Board server's receipt;
 * 'none' means no draft is stored yet.
 */
(function () {
  'use strict';

  var PROTOCOL = 'master-board.artifact/1';
  /** The Board's draft limit; init may only lower it. */
  var MAX_TEXT = 16000;
  var MARKER = /^[A-Za-z0-9 _.:#-]{1,120}$/;
  var parentWindow = window.parent && window.parent !== window ? window.parent : null;

  var session = null;       // { nonce, artifactId, revision, origin, questions, features }
  /*
   * questionId -> the saved version this page has actually shown, sent as each draft's base.
   * It advances only when the Board confirms this page's own text, or when the page calls
   * adoptDraft() after displaying the Board's text: never because a receipt merely arrived,
   * so a later keystroke here can't replace a version this page never showed.
   */
  var versions = {};
  var reported = {};        // questionId -> newest saved version the Board has reported
  var lastSent = {};        // questionId -> the last text this page sent
  var lastInfo = null;      // what the latest init said, for connect() after init
  var handlers = { init: [], state: [], focus: [] };
  var waiting = [];

  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function isString(value) { return typeof value === 'string'; }
  /** Draft versions are non-negative safe integers. */
  function isVersion(value) { return typeof value === 'number' && Math.floor(value) === value && value >= 0 && value <= 9007199254740991; }
  function emit(type, payload) {
    handlers[type].slice().forEach(function (handler) {
      try { handler(copy(payload)); } catch (error) { setTimeout(function () { throw error; }); }
    });
  }

  function send(message) {
    if (!session || !parentWindow) return false;
    message.protocol = PROTOCOL;
    message.nonce = session.nonce;
    message.artifactId = session.artifactId;
    message.revision = session.revision;
    // Only the Board origin that sent init receives this.
    parentWindow.postMessage(message, session.origin);
    return true;
  }

  function registered(questionId) { return session !== null && session.questions.indexOf(questionId) !== -1; }

  function onMessage(event) {
    if (!parentWindow || event.source !== parentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.protocol !== PROTOCOL || !isString(data.type) || !isString(data.nonce)) return;

    if (data.type === 'init') {
      if (!isString(data.artifactId) || !isString(data.revision) || !Array.isArray(data.questions)) return;
      // A later init (a new load or a re-handshake) must come from the same Board origin.
      if (session && session.origin !== event.origin) return;
      var drafts = {};
      versions = {};
      reported = {};
      lastSent = {};
      // The init drafts are what a bridge-aware page shows on load: their versions count as shown.
      (Array.isArray(data.drafts) ? data.drafts : []).forEach(function (draft) {
        if (!draft || !isString(draft.questionId) || !isString(draft.text) || typeof draft.version !== 'number') return;
        drafts[draft.questionId] = { text: draft.text, version: draft.version, savedAt: isString(draft.savedAt) ? draft.savedAt : null };
        versions[draft.questionId] = draft.version;
        reported[draft.questionId] = draft.version;
      });
      var features = data.features && typeof data.features === 'object' ? data.features : {};
      var limit = data.limits && typeof data.limits.draft === 'number' && data.limits.draft > 0 ? Math.min(data.limits.draft, MAX_TEXT) : MAX_TEXT;
      session = {
        nonce: data.nonce, artifactId: data.artifactId, revision: data.revision, origin: event.origin, draftLimit: limit,
        questions: data.questions.filter(isString),
        features: {
          draft: features.draft === true, position: features.position === true, focusQuestion: features.focusQuestion === true,
          state: features.state === true, submit: false, review: false,
        },
      };
      send({ type: 'ready' });
      var info = api();
      info.drafts = drafts;
      info.position = isString(data.position) ? data.position : null;
      info.currentQuestion = isString(data.currentQuestion) ? data.currentQuestion : null;
      lastInfo = info;
      emit('init', { questions: session.questions, drafts: drafts, position: info.position, currentQuestion: info.currentQuestion, features: session.features, draftLimit: limit });
      waiting.splice(0).forEach(function (resolve) { resolve(info); });
      return;
    }

    if (!session || event.origin !== session.origin || data.nonce !== session.nonce
      || data.artifactId !== session.artifactId || data.revision !== session.revision) return;

    if (data.type === 'state' && !('questionId' in data) && 'position' in data) {
      // The page's resume marker as the Board now holds it for this revision.
      emit('state', { questionId: null, position: isString(data.position) ? data.position : null });
    } else if (data.type === 'state' && isString(data.questionId)) {
      var draft = data.draft;
      var q = data.questionId;
      if (draft && isVersion(draft.version)) {
        // Every receipt, held included, reports the Board's saved version: adoptDraft() may take it once the page shows that text.
        reported[q] = Math.max(reported[q] || 0, draft.version);
        // Only the Board saving exactly what this page sent moves the base by itself; a held receipt never does.
        if (draft.status === 'saved' && isString(draft.text) && lastSent[q] === draft.text) versions[q] = Math.max(versions[q] || 0, draft.version);
      }
      emit('state', {
        questionId: data.questionId, draft: data.draft || null, response: isString(data.response) ? data.response : null,
        reason: data.reason === 'too-long' || data.reason === 'not-seen' ? data.reason : null,
      });
    } else if (data.type === 'focus' && isString(data.questionId)) {
      emit('focus', { questionId: data.questionId });
    }
  }

  function api() {
    return {
      connected: session !== null,
      features: session ? copy(session.features) : { draft: false, position: false, focusQuestion: false, state: false, submit: false, review: false },
      questions: session ? session.questions.slice() : [],
      draftLimit: session ? session.draftLimit : MAX_TEXT,
      listen: listen,
      saveDraft: saveDraft,
      adoptDraft: adoptDraft,
      focusQuestion: focusQuestion,
      savePosition: savePosition,
    };
  }

  /**
   * Call after this page displays the Board's saved text for a question (from a receipt):
   * the page's next draft is then based on that version. Only a version the Board reported.
   */
  function adoptDraft(questionId, version) {
    if (!session || !registered(questionId) || !isVersion(version) || version > (reported[questionId] || 0)) return false;
    versions[questionId] = version;
    return true;
  }

  function listen(type, handler) {
    if (!handlers[type] || typeof handler !== 'function') throw new TypeError('listen(type, handler): type is init, state or focus.');
    handlers[type].push(handler);
    return function unlisten() {
      var index = handlers[type].indexOf(handler);
      if (index !== -1) handlers[type].splice(index, 1);
    };
  }

  /** Returns false when not connected, the feature is off, the question is not registered or the text is too long. */
  function saveDraft(questionId, text) {
    if (!session || !session.features.draft || !registered(questionId) || !isString(text) || text.length > session.draftLimit) return false;
    lastSent[questionId] = text;
    return send({ type: 'draft', questionId: questionId, text: text, baseVersion: versions[questionId] || 0 });
  }

  function focusQuestion(questionId) {
    if (!session || !session.features.focusQuestion || !registered(questionId)) return false;
    return send({ type: 'focus-question', questionId: questionId });
  }

  function savePosition(marker) {
    if (!session || !session.features.position || !isString(marker) || !MARKER.test(marker)) return false;
    return send({ type: 'position', marker: marker });
  }

  /** Resolves once the Board's init arrives; rejects outside the Board or after the timeout. */
  function connect(options) {
    var timeoutMs = options && typeof options.timeoutMs === 'number' ? options.timeoutMs : 4000;
    if (session && lastInfo) return Promise.resolve(lastInfo);
    if (!parentWindow) return Promise.reject(new Error('Not inside La Régie.'));
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        var index = waiting.indexOf(done);
        if (index !== -1) waiting.splice(index, 1);
        reject(new Error('La Régie did not answer.'));
      }, timeoutMs);
      function done(info) { clearTimeout(timer); resolve(info); }
      waiting.push(done);
      // The Board's own init may already have gone before this script ran: ask for it again.
      parentWindow.postMessage({ protocol: PROTOCOL, type: 'hello' }, '*');
    });
  }

  window.addEventListener('message', onMessage);
  window.MasterBoardArtifact = Object.freeze({
    protocol: PROTOCOL, connect: connect, listen: listen, saveDraft: saveDraft, adoptDraft: adoptDraft, focusQuestion: focusQuestion, savePosition: savePosition,
  });
})();
