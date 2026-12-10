// A mail's HTML runs in an empty sandbox: no script, no same origin, no network.
const POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
const STYLE = 'body{margin:16px;color:#1d1b18;font:16px/1.5 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}';
const XHTML = 'http://www.w3.org/1999/xhtml';
const KEEP = new Set(['html', 'head', 'body', 'style', 'div', 'span', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'strong', 'i', 'em', 'u', 's', 'small', 'big', 'sub', 'sup', 'font', 'center',
  'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'img', 'section', 'article', 'header', 'footer', 'main', 'aside', 'figure', 'figcaption', 'address', 'abbr', 'cite', 'q', 'mark', 'del', 'ins']);
/** These lose their words too: their content is code, or the parser reads it in a way that could change after a second parse. */
const DROP = new Set(['script', 'template', 'noscript', 'iframe', 'frame', 'frameset', 'noframes', 'noembed', 'embed', 'object', 'applet', 'title', 'textarea', 'xmp', 'listing', 'plaintext', 'select', 'meta', 'base', 'link', 'portal']);
const ATTRIBUTES = new Set(['style', 'class', 'id', 'align', 'valign', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'bgcolor', 'color', 'face', 'size', 'dir', 'lang', 'alt', 'title']);

function clean(doc: Document) {
  const walker = doc.createNodeIterator(doc, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  const comments: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) comments.push(node);
  comments.forEach(node => node.parentNode?.removeChild(node));
  for (const node of Array.from(doc.querySelectorAll('*'))) {
    if (!node.isConnected) continue;
    if (node.namespaceURI !== XHTML || DROP.has(node.localName)) { node.remove(); continue; }
    // An unknown element, such as a link, keeps its words and loses itself.
    if (!KEEP.has(node.localName)) { node.replaceWith(...Array.from(node.childNodes)); continue; }
    for (const { name, value } of Array.from(node.attributes)) {
      const inlineImage = node.localName === 'img' && name === 'src' && /^data:image\/(png|gif|jpeg|webp);/i.test(value);
      if (!ATTRIBUTES.has(name) && !inlineImage) node.removeAttribute(name);
    }
  }
}

const allowed = (doc: Document) => Array.from(doc.querySelectorAll('*')).every(node => node.namespaceURI === XHTML && KEEP.has(node.localName)
  && Array.from(node.attributes).every(({ name, value }) => ATTRIBUTES.has(name) || (node.localName === 'img' && name === 'src' && /^data:image\//i.test(value))));

/*
 * The frame's policy stops loading, but a click could still navigate to an address the Board's frame-src allows, and that
 * address would reach the browser's history. So the document keeps only a fixed list of plain elements and attributes:
 * nothing in it leads anywhere. DOMParser builds an inert document, so nothing here runs or loads. The result is parsed once
 * more and checked, because a second parse can build a different tree. If it fails the check, he gets the plain text.
 */
export function mailDocument(mail: { html: string | null; text: string }) {
  const doc = new DOMParser().parseFromString(mail.html ?? '', 'text/html');
  clean(doc);
  let safe = mail.html !== null && allowed(new DOMParser().parseFromString(doc.documentElement.outerHTML, 'text/html'));
  if (!safe) {
    doc.head.replaceChildren();
    const pre = doc.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;font:inherit;margin:0';
    pre.textContent = mail.text || (mail.html === null ? '' : doc.body.textContent ?? '');
    doc.body.replaceChildren(pre);
    safe = true;
  }
  const style = doc.createElement('style');
  style.textContent = STYLE;
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = POLICY;
  doc.head.prepend(policy, style);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
