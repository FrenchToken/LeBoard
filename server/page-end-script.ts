/*
 * "Not understood well: where?" on an Artifacts page (shared/page-record.ts). The Board asks the page for one click on
 * a passage; the page outlines the block under the pointer and reports the one clicked, quoted the way notes quote a
 * passage (server/page-notes-script.ts: folded text, 32 characters of context), with the id of the element around it.
 *   Board → page  master-board:pick         {on: boolean}
 *   page → Board  master-board:picked       {selection: {exact, prefix, suffix, start, end}, block: id | null}
 *   page → Board  master-board:pick-cancel  {}  (Escape)
 * It runs after the notes script, whose boardFold it uses. Plain strings: the server's compiler may rename helpers.
 */

const PAGE_PICK_DOM = String.raw`
(function () {
  var BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,pre,blockquote,figcaption,figure,td,th,dd,dt,summary,caption';
  var BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|BR|CAPTION|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEAD|HEADER|HR|HTML|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TITLE|TR|UL)$/;
  var SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
  var MAX = 600, CTX = 32, on = false, hovered = null;
  function blockOf(target) {
    var el = target instanceof Element ? target.closest(BLOCKS) : null;
    if (!el && target instanceof Element) el = target.closest('div,section,article');
    return el && (el.textContent || '').trim() ? el : null;
  }
  function hover(el) {
    if (hovered === el) return;
    if (hovered) hovered.classList.remove('board-pick-hover');
    hovered = el;
    if (el) el.classList.add('board-pick-hover');
  }
  function quote(el) {
    var pieces = [], nodes = [];
    var walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT, { acceptNode: function (n) {
      for (var e = n.parentElement; e; e = e.parentElement) if (SKIP.test(e.tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    } });
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      var b = null;
      for (var e = n.parentElement; e; e = e.parentElement) if (BLOCK.test(e.tagName)) { b = e; break; }
      pieces.push({ text: n.data, block: b }); nodes.push(n);
    }
    var ix = boardFold(pieces), first = -1, last = -1;
    for (var k = 0; k < nodes.length; k++) if (el.contains(nodes[k])) { if (first < 0) first = k; last = k; }
    if (first < 0) return null;
    var s = -1, end = -1;
    for (var i = 0; i < ix.node.length; i++) { if (ix.node[i] >= first && ix.node[i] <= last) { if (s < 0) s = i; end = i + 1; } }
    if (s < 0) return null;
    while (s < end && ix.text[s] === ' ') s++;
    while (end > s && ix.text[end - 1] === ' ') end--;
    if (end <= s) return null;
    if (end - s > MAX) end = s + MAX;
    return { exact: ix.text.slice(s, end), prefix: ix.text.slice(Math.max(0, s - CTX), s), suffix: ix.text.slice(end, end + CTX), start: s, end: end };
  }
  function set(next) {
    on = next;
    document.documentElement.classList.toggle('board-pick', on);
    if (!on) hover(null);
  }
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.type !== 'master-board:pick') return;
    set(e.data.on === true);
  });
  addEventListener('mousemove', function (e) { if (on) hover(blockOf(e.target)); }, true);
  addEventListener('click', function (e) {
    if (!on) return;
    e.preventDefault(); e.stopPropagation();
    var el = blockOf(e.target), selection = el && quote(el);
    if (!selection) return;
    var around = el.closest('[id]');
    set(false);
    parent.postMessage({ type: 'master-board:picked', selection: selection, block: around ? around.id : null }, '*');
  }, true);
  addEventListener('keydown', function (e) {
    if (on && e.key === 'Escape') { set(false); parent.postMessage({ type: 'master-board:pick-cancel' }, '*'); }
  }, true);
})();
`;

const PAGE_PICK_STYLE = `html.board-pick body,html.board-pick body *{cursor:pointer}`
  + `.board-pick-hover{outline:2px solid rgba(76,110,245,.6);outline-offset:3px;border-radius:3px}`;

export const PAGE_PICK = `<script>${PAGE_PICK_DOM}</script><style>${PAGE_PICK_STYLE}</style>`;
