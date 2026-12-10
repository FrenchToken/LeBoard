/*
 * The smallest document react-dom/client needs to mount and update plain elements in Node, for tests that count
 * renders (#471). No layout, no events, no styles beyond a record. Call `installMiniDom()` before importing react-dom.
 */

class Node_ {
  childNodes: Node_[] = [];
  parentNode: Node_ | null = null;
  ownerDocument: Document_;
  constructor(readonly nodeType: number, readonly nodeName: string, owner: Document_ | null) { this.ownerDocument = owner ?? (this as unknown as Document_); }
  get firstChild(): Node_ | null { return this.childNodes[0] ?? null; }
  get lastChild(): Node_ | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): Node_ | null { const list = this.parentNode?.childNodes; return list ? list[list.indexOf(this) + 1] ?? null : null; }
  appendChild(child: Node_) { child.parentNode?.removeChild(child); this.childNodes.push(child); child.parentNode = this; return child; }
  insertBefore(child: Node_, before: Node_ | null) {
    if (!before) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child); child.parentNode = this; return child;
  }
  removeChild(child: Node_) { const at = this.childNodes.indexOf(child); if (at >= 0) this.childNodes.splice(at, 1); child.parentNode = null; return child; }
  addEventListener() {}
  removeEventListener() {}
  get textContent(): string { return this.childNodes.map(child => child.textContent).join(''); }
  set textContent(value: string) { this.childNodes = []; if (value) this.appendChild(new Text_(value, this.ownerDocument)); }
}

class Text_ extends Node_ {
  constructor(public nodeValue: string, owner: Document_) { super(3, '#text', owner); }
  get data() { return this.nodeValue; }
  set data(value: string) { this.nodeValue = value; }
  override get textContent() { return this.nodeValue; }
  override set textContent(value: string) { this.nodeValue = value; }
}

class Element_ extends Node_ {
  attributes = new Map<string, string>();
  style: Record<string, string> & { setProperty: (name: string, value: string) => void; removeProperty: (name: string) => void };
  namespaceURI: string;
  constructor(readonly tagName: string, owner: Document_, namespace = 'http://www.w3.org/1999/xhtml') {
    super(1, tagName.toUpperCase(), owner);
    this.namespaceURI = namespace;
    const style = {} as Element_['style'];
    style.setProperty = (name, value) => { style[name] = value; };
    style.removeProperty = name => { delete style[name]; };
    this.style = style;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  setAttributeNS(_ns: string, name: string, value: string) { this.setAttribute(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  removeAttributeNS(_ns: string, name: string) { this.removeAttribute(name); }
  get innerHTML() { return ''; }
  set innerHTML(_value: string) { this.childNodes = []; }
  /** The text and the class of every element, enough to compare two renders. */
  get outer(): string {
    const cls = this.attributes.get('class');
    return `<${this.tagName}${cls ? ` class="${cls}"` : ''}>${this.childNodes.map(child => child instanceof Element_ ? child.outer : child.textContent).join('')}</${this.tagName}>`;
  }
}

class Document_ extends Node_ {
  documentElement: Element_;
  body: Element_;
  defaultView: unknown = globalThis;
  constructor() {
    super(9, '#document', null);
    this.documentElement = new Element_('html', this);
    this.body = new Element_('body', this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) { return new Element_(tag, this); }
  createElementNS(namespace: string, tag: string) { return new Element_(tag, this, namespace); }
  createTextNode(text: string) { return new Text_(text, this); }
  createComment(text: string) { const node = new Text_(text, this); return Object.assign(node, { nodeType: 8 }); }
  get activeElement() { return this.body; }
}

export type MiniElement = Element_;

export function installMiniDom() {
  const document = new Document_();
  const g = globalThis as Record<string, unknown>;
  g.document = document;
  g.window = globalThis;
  g.HTMLElement = Element_;
  g.HTMLIFrameElement = class {};
  g.Element = Element_;
  g.Node = Node_;
  if (!('navigator' in g)) g.navigator = { userAgent: 'node' };
  g.addEventListener ??= () => {};
  g.removeEventListener ??= () => {};
  g.IS_REACT_ACT_ENVIRONMENT = true;
  return document;
}
