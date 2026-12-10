/** Sandboxed page → Board outline. The Board scrolls its reader because the frame grows with its content. */
export const PAGE_OUTLINE_SCRIPT = String.raw`
(function () {
  var items = [], last = '', active = '', viewport = 0, pending = 0;
  function activeAt(top) {
    var current = items[0];
    for (var i = 0; i < items.length; i++) { if (items[i].top <= top + 8) current = items[i]; else break; }
    if (current && current.id !== active) { active = current.id; parent.postMessage({ type: 'master-board:outline-active', id: active }, '*'); }
  }
  function report() {
    pending = 0;
    var headings = Array.from(document.querySelectorAll('h1,h2,h3')).filter(function (node) { return node.getClientRects().length; }).slice(0, 200);
    items = headings.map(function (node) {
      if (!node.id) {
        var base = (node.textContent || 'section').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'section';
        var id = 'mb-' + base, n = 2;
        while (document.getElementById(id)) id = 'mb-' + base + '-' + n++;
        node.id = id;
      }
      var anchors = [], parentNode = node.parentElement;
      while (parentNode && parentNode !== document.body) { if (parentNode.id) anchors.push(parentNode.id); parentNode = parentNode.parentElement; }
      return { id: node.id, level: Number(node.tagName.slice(1)), text: (node.textContent || '').trim().slice(0, 300),
        top: Math.max(0, node.getBoundingClientRect().top + scrollY), anchors: anchors.slice(0, 20) };
    });
    var value = JSON.stringify(items);
    if (value !== last) { last = value; parent.postMessage({ type: 'master-board:outline', items: items }, '*'); }
    activeAt(viewport);
  }
  function later() { if (!pending) pending = requestAnimationFrame(report); }
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data) return;
    var data = event.data;
    if (data.type === 'master-board:outline-viewport' && Number.isFinite(data.top)) { viewport = Math.max(0, data.top); activeAt(viewport); }
    if (data.type === 'master-board:scroll-to' && typeof data.id === 'string' && data.id.length <= 500) {
      var target = document.getElementById(data.id);
      if (target) parent.postMessage({ type: 'master-board:outline-target', id: data.id, top: Math.max(0, target.getBoundingClientRect().top + scrollY) }, '*');
    }
    if (data.type === 'master-board:outline-request') { last = ''; report(); }
  });
  function start() {
    new MutationObserver(later).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['id', 'hidden', 'class', 'style'] });
    new ResizeObserver(later).observe(document.documentElement);
    if (typeof IntersectionObserver !== 'undefined') {
      var observer = new IntersectionObserver(function () { activeAt(viewport); });
      document.querySelectorAll('h1,h2,h3').forEach(function (node) { observer.observe(node); });
    }
    report();
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start); else start();
  addEventListener('resize', later); addEventListener('scroll', function () { activeAt(scrollY + viewport); });
})();
`;
