import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ArtifactStore } from './artifacts';
import type { PageStore } from './page-store';
import { PAGE_NOTES } from './page-notes-script';
import { PAGE_PICK } from './page-end-script';
import { PAGE_GUTTER_CSS } from '../shared/page-gutter';
import { PAGE_VIEW, viewHeightUnits } from './page-view-script';
import { PAGE_REGIONS } from './page-regions-script';
import { observerRead } from './observer-titles';
import { DARK_FIGURE_PAPER, applyBoardCanvasTheme, injectAfterHead, type BoardTheme } from '../shared/board-canvas';

export const ARTIFACT_CONTENT_ADDRESS = 'artifact-content.json';

/** Before the page's own markup: a web link opens in a new tab instead of replacing the framed page. */
const PAGE_LINKS = `<script>addEventListener('click',e=>{const a=e.target instanceof Element&&e.target.closest('a[href]');if(a&&/^https?:/i.test(a.getAttribute('href')||''))a.target='_blank';},true);`
  // The page's own height, so the Board shows its questions with it instead of a scrolling frame.
  // A question linked to a step (#id) gets an empty slot of its card's height after that element; the page
  // reports each slot's top, and the Board places the card there. Answers never enter the page.
  + `addEventListener('load',()=>{const slots={};`
  + `addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='master-board:anchor'||typeof e.data.id!=='string'||!/^[\\w.:-]{1,200}$/.test(e.data.id))return;const el=document.getElementById(e.data.id)||document.querySelector('[data-mb-step="'+e.data.id+'"]');if(!el)return;el.tabIndex=-1;el.focus({preventScroll:true});parent.postMessage({type:'master-board:anchor-top',serial:e.data.serial,top:el.getBoundingClientRect().top+scrollY},'*');});`
  + `const send=()=>{const at={};for(const id in slots){const s=slots[id];if(s.isConnected)at[id]=s.getBoundingClientRect().top+scrollY;}`
  // The root scrollHeight is at least the frame viewport. Using it makes a taller frame a permanent floor.
  // The body box can shrink; its scrollHeight also includes content that extends beyond the box.
  + `const body=document.body;const height=body?Math.max(body.offsetHeight,body.scrollHeight)+body.getBoundingClientRect().top+scrollY+(parseFloat(getComputedStyle(body).marginBottom)||0):0;`
  + `parent.postMessage({type:'master-board:page-height',height:Math.max(1,Math.ceil(height)),width:document.documentElement.scrollWidth,slots:at},'*');};`
  + `addEventListener('message',e=>{if(e.source!==parent||!e.data||e.data.type!=='master-board:slots'||!Array.isArray(e.data.slots))return;`
  + `for(const {id,height} of e.data.slots){const el=typeof id==='string'&&document.getElementById(id);if(!el)continue;`
  + `let s=slots[id];if(!s){s=document.createElement('div');s.setAttribute('data-board-slot',id);slots[id]=s;}`
  + `if(s.previousElementSibling!==el)el.after(s);s.style.height=Math.max(0,Math.min(4000,Number(height)||0))+'px';}send();});`
  // #398: a disclosure that opens or closes reports the new height at once (the observer reports it too, a frame later).
  + `send();const observer=new ResizeObserver(send);observer.observe(document.documentElement);if(document.body)observer.observe(document.body);addEventListener('toggle',send,true);});</script>`;
/**
 * The board's theme wins over the OS: each prefers-color-scheme query (CSS or matchMedia) becomes always true or always
 * false, and the framed document gets the board's color-scheme. #589: a framed document with a different color-scheme
 * from its frame sits on an opaque white canvas, so a figure and the frame around it must name the same scheme.
 * The head also gives the Board tokens (`--bg`, `--ink`, …) at zero specificity: a page's own tokens still win.
 */
/**
 * #606: bridge text selection inside a sandboxed interactive figure back to DocumentFigure through FIGURE_PROTOCOL.
 * Runs only when the Board requested the figure with ?boardFigureToken=. Reports the selected label in the figure's
 * own folded text (matching #538 FigurePart) and its frame-local bounding rect.
 */
export const FIGURE_SELECTION_SCRIPT = `<script data-board-figure-selection>(function(){`
  + `var token=new URLSearchParams(location.search).get("boardFigureToken");if(!token)return;`
  + `var PROTO="master-board.figure/1",CTX=32,SVGNS="http://www.w3.org/2000/svg";`
  // The Board paints its paper inside the frame. Match the surrounding stage when fixed dark ink needs a lighter paper.
  + `window.addEventListener("load",function(){
    var root=document.documentElement,body=document.body;
    if(root.dataset.theme!=="dark"||!body)return;
    var rgb=getComputedStyle(body).color.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
    if(!rgb||0.2126*rgb[1]+0.7152*rgb[2]+0.0722*rgb[3]>=128)return;
    root.style.setProperty("background-color","${DARK_FIGURE_PAPER}","important");
    body.style.setProperty("background-color","${DARK_FIGURE_PAPER}","important");
    parent.postMessage({protocol:PROTO,type:"dark-ink",token:token},"*");
  });`
  + `var BLOCK=/^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|BR|CAPTION|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEAD|HEADER|HR|HTML|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TITLE|TR|UL)$/;`
  + `var SKIP=/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;`
  + `var had=false,timer=0;`
  + `function svgText(n){for(var e=n.parentElement;e;e=e.parentElement)if(e.namespaceURI===SVGNS&&e.localName==="text")return e;return null;}`
  + `function fold(){`
  + `var root=document.body||document.documentElement;if(!root)return null;`
  + `var pieces=[],nodes=[];`
  + `var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:function(n){for(var e=n.parentElement;e;e=e.parentElement)if(SKIP.test(e.tagName)||e.hasAttribute("data-mb-ui"))return NodeFilter.FILTER_REJECT;return NodeFilter.FILTER_ACCEPT;}});`
  + `for(var n=w.nextNode();n;n=w.nextNode()){var b=svgText(n);if(!b)for(var e=n.parentElement;e;e=e.parentElement)if(BLOCK.test(e.tagName)){b=e;break;}pieces.push({text:n.data,block:b});nodes.push(n);}`
  + `var text="",node=[],off=[],space=true,blk=null;`
  + `for(var p=0;p<pieces.length;p++){var t=pieces[p].text;if(pieces[p].block!==blk&&!space){text+=" ";node.push(p);off.push(0);space=true;}blk=pieces[p].block;`
  + `for(var i=0;i<t.length;i++){if(/\s/.test(t[i])){if(!space){text+=" ";node.push(p);off.push(i);space=true;}}else{text+=t[i];node.push(p);off.push(i);space=false;}}}`
  + `return{text:text,node:node,off:off,nodes:nodes};}`
  + `function point(container,offset,end){if(container.nodeType===3)return[container,offset];var root=document.body||document.documentElement,w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),r=document.createRange();if(end){r.setStart(root,0);r.setEnd(container,offset);}else{r.setStart(container,offset);r.setEnd(root,root.childNodes.length);}var last=null;for(var n=w.nextNode();n;n=w.nextNode()){if(r.intersectsNode(n)){if(!end)return[n,0];last=n;}else if(last)break;}return last?[last,last.data.length]:null;}`
  + `function indexAt(f,n,o,end){var ni=f.nodes.indexOf(n);if(ni<0)return -1;if(end){for(var i=f.node.length-1;i>=0;i--)if(f.node[i]<ni||(f.node[i]===ni&&f.off[i]<o))return i+1;return 0;}for(var i=0;i<f.node.length;i++)if(f.node[i]>ni||(f.node[i]===ni&&f.off[i]>=o))return i;return f.text.length;}`
  + `function stateOf(r){var el=r.commonAncestorContainer.nodeType===1?r.commonAncestorContainer:r.commonAncestorContainer.parentElement;for(var e=el;e;e=e.parentElement)if(e.hasAttribute&&e.hasAttribute("data-mb-state"))return e.getAttribute("data-mb-state");return (document.body&&document.body.getAttribute("data-mb-state"))||document.documentElement.getAttribute("data-mb-state")||null;}`
  + `function report(){timer=0;var sel=window.getSelection();if(!sel||sel.isCollapsed||!sel.rangeCount){if(had){had=false;parent.postMessage({protocol:PROTO,type:"selection",token:token,part:null,state:null,rect:null},"*");}return;}`
  + `var r=sel.getRangeAt(0),f=fold();if(!f)return;`
  + `var s=point(r.startContainer,r.startOffset,false),e=point(r.endContainer,r.endOffset,true);if(!s||!e)return;`
  + `var a=indexAt(f,s[0],s[1],false),b=indexAt(f,e[0],e[1],true);if(a<0||b<=a)return;`
  + `while(a<b&&f.text[a]===" ")a++;while(b>a&&f.text[b-1]===" ")b--;`
  + `var exact=f.text.slice(a,b);if(!exact||exact.length>2000)return;`
  + `var rect=r.getBoundingClientRect();if(!rect.width&&!rect.height){var list=r.getClientRects();for(var i=0;i<list.length;i++)if(list[i].width||list[i].height){rect=list[i];break;}}`
  + `had=true;parent.postMessage({protocol:PROTO,type:"selection",token:token,part:{text:exact,prefix:f.text.slice(Math.max(0,a-CTX),a),suffix:f.text.slice(b,b+CTX),start:a},state:stateOf(r),rect:{top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right}},"*");}`
  + `function later(){clearTimeout(timer);timer=setTimeout(report,60);}`
  + `document.addEventListener("mouseup",later);document.addEventListener("keyup",later);document.addEventListener("selectionchange",later);`
  + `window.addEventListener("message",function(e){if(e.source===parent&&e.data&&e.data.protocol===PROTO&&e.data.type==="clear-selection"&&e.data.token===token){had=false;var sel=window.getSelection();if(sel)sel.removeAllRanges();}});`
  + `})();</script>`;

export function withBoardTheme(html: string, theme: BoardTheme): { html: string; head: string } {
  // One engine for every framed page, figure and artifact: the same as <BoardCanvas> (shared/board-canvas.ts).
  return applyBoardCanvasTheme(html, theme);
}
/** After <head>, or after the doctype: a script before the doctype would put the page in quirks mode. */
export function withPageLinks(html: string, theme: BoardTheme | null = null, doc = false): string {
  // #409: the regions script comes right after the link script, before the Board's view script (it re-maps measures in
  // document mode) and before the page's own scripts: it keeps the browser's own measuring functions, and its message
  // listener is the first one a page script could compete with. When a page script comes before the injection point,
  // the script could not trust its measures: it is left out, and the read stays unknown.
  const point = /<head[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  const regions = /<script\b/i.test(point ? html.slice(0, point.index + point[0].length) : '') ? '' : PAGE_REGIONS;
  // PageFrame owns the viewport height. A page's root 100vh/100% minimum must not feed that height back.
  let head = PAGE_LINKS + regions + `<style data-board-frame-size>html,body{height:auto!important;min-height:0!important}</style>` + PAGE_GUTTER_CSS + PAGE_NOTES + PAGE_PICK + PAGE_VIEW;
  // #312: shown as a Board document (PageFrame `doc`), the page's 100vh is the visible height under the Board's bar.
  if (doc) html = viewHeightUnits(html);
  if (theme) {
    const themed = withBoardTheme(html, theme);
    html = themed.html; head += themed.head;
  }
  return injectAfterHead(html, head);
}

/** Reuse the origin embedded in already-open tabs' frame-src policies. */
function contentPort(store: ArtifactStore): number {
  try {
    const saved = JSON.parse(readFileSync(join(store.runtime.dataDir, ARTIFACT_CONTENT_ADDRESS), 'utf8'));
    if (saved.schema !== 1 || !Number.isInteger(saved.port) || saved.port < 1024 || saved.port > 65535 || saved.port === store.runtime.port) {
      throw new Error('Invalid saved artifact content address.');
    }
    return saved.port;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

function saveContentPort(store: ArtifactStore, port: number) {
  mkdirSync(store.runtime.dataDir, { recursive: true, mode: 0o700 });
  const target = join(store.runtime.dataDir, ARTIFACT_CONTENT_ADDRESS);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ schema: 1, port }) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, target);
  } finally { try { unlinkSync(temporary); } catch { /* Already renamed, or never created. */ } }
}

/** This server has no database mutations, credentials, file picker or general Board API. */
/**
 * #441: whether a page (`page:<id>`) or an artifact (`artifact:<id>`) is private for an observer: the same rule as the
 * observer filter on /api/pages rows. The content server's own port receives the observer cookie (cookies ignore ports).
 */
export type ObserverHidden = (key: string) => boolean | Promise<boolean>;
export function startArtifactContent(store:ArtifactStore,pages?:PageStore,observerHidden?:ObserverHidden):Promise<{close:()=>Promise<void>}> {
  const port = contentPort(store);
  return new Promise((resolve, reject)=>{
    const app=new Hono();
    app.use('*',async(c,next)=>{
      if(!/^127\.0\.0\.1:\d+$/.test(c.req.header('host')??''))return c.text('Unavailable',403);
      c.header('Vary','Origin');
      const origin=c.req.header('origin');
      const readers=[`http://127.0.0.1:${store.runtime.port}`,`http://localhost:${store.runtime.port}`,'http://127.0.0.1:5176','http://localhost:5176'];
      if(origin&&readers.includes(origin)){
        c.header('Access-Control-Allow-Origin',origin);
        c.header('Access-Control-Expose-Headers','Content-Range, Accept-Ranges');
        if(c.req.method==='OPTIONS'){
          c.header('Access-Control-Allow-Methods','GET, HEAD');c.header('Access-Control-Allow-Headers','Range');return c.body(null,204);
        }
      }
      c.header('Content-Security-Policy',`default-src 'none'; script-src 'unsafe-inline' ${store.contentOrigin}; style-src 'unsafe-inline' ${store.contentOrigin}; img-src data: ${store.contentOrigin}; media-src ${store.contentOrigin}; font-src ${store.contentOrigin}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts; frame-ancestors http://127.0.0.1:${store.runtime.port} http://localhost:${store.runtime.port} http://127.0.0.1:5176 http://localhost:5176`);
      c.header('X-Content-Type-Options','nosniff');c.header('Referrer-Policy','no-referrer');await next();
    });
    // #441: an observer (its cookie or `?observer=1`) reads a public page or bundle only. Without the rule, nothing.
    const hiddenFromObserver=async(c:Parameters<typeof observerRead>[0],key:string)=>{
      if(!observerRead(c))return false;
      if(!observerHidden)return true;
      try{return await observerHidden(key);}catch{return true;}
    };
    app.use('/bundles/:id/*',async(c,next)=>(await hiddenFromObserver(c,`artifact:${c.req.param('id')}`))?c.text('Unavailable',403):next());
    app.use('/pages/:id/*',async(c,next)=>(await hiddenFromObserver(c,`page:${c.req.param('id')}`))?c.text('Unavailable',403):next());
    app.get('/bundles/:id/:revision/*',c=>{
      const prefix=`/bundles/${c.req.param('id')}/${c.req.param('revision')}/`;
      let path;try{path=decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length));}catch{return c.text('Unavailable',404);}
      try{const data=store.content(c.req.param('id'),c.req.param('revision'),path);c.header('Content-Type',data.mime);
        c.header('Accept-Ranges','bytes');
        const range=c.req.header('range');
        if(range){const m=range.match(/^bytes=(\d*)-(\d*)$/);const length=data.bytes.length;
          if(!m||!m[1]&&!m[2]){c.header('Content-Range',`bytes */${length}`);return c.body(null,416);}
          const start=m[1]?Number(m[1]):Math.max(0,length-Number(m[2]));const end=m[1]?(m[2]?Math.min(Number(m[2]),length-1):length-1):length-1;
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=length){c.header('Content-Range',`bytes */${length}`);return c.body(null,416);}
          c.header('Content-Range',`bytes ${start}-${end}/${length}`);c.header('Content-Length',String(end-start+1));return c.body(new Uint8Array(data.bytes.subarray(start,end+1)),206);
        }
        // #589: a framed figure asks the Board's theme (?theme=): it gets the Board's color-scheme, as a page does.
        // #606: a framed figure with ?boardFigureToken= also bridges text selection back to the document reader.
        const theme=c.req.query('theme');
        const figureToken=c.req.query('boardFigureToken');
        if(/^text\/html/i.test(data.mime)&&(theme==='light'||theme==='dark'||Boolean(figureToken))){
          let html=Buffer.from(data.bytes).toString('utf8');
          let head='';
          if(theme==='light'||theme==='dark'){const themed=withBoardTheme(html,theme);html=themed.html;head+=themed.head;}
          if(figureToken)head+=FIGURE_SELECTION_SCRIPT;
          return c.body(injectAfterHead(html,head));
        }
        c.header('Content-Length',String(data.bytes.length));return c.body(new Uint8Array(data.bytes));}
      catch{return c.text('Unavailable',404);}
    });
    // Artifacts section: one agent HTML page version. Opaque origin (sandbox without allow-same-origin), no network,
    // external links open in a new tab. The board frames it with the theme's color-scheme.
    app.get('/pages/:id/:version',c=>{
      if(!pages)return c.text('Unavailable',404);
      const version=Number(c.req.param('version'));
      let html:string;try{html=pages.served(c.req.param('id'),version);}catch{return c.text('Unavailable',404);}
      c.header('Content-Security-Policy',`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors http://127.0.0.1:${store.runtime.port} http://localhost:${store.runtime.port} http://127.0.0.1:5176 http://localhost:5176`);
      c.header('Content-Type','text/html; charset=utf-8');
      const theme=c.req.query('theme');
      return c.body(withPageLinks(html,theme==='light'||theme==='dark'?theme:null,c.req.query('doc')==='1'));
    });
    const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port},info=>{
      try { if (!port) saveContentPort(store, info.port); }
      catch (error) { server.close(); reject(error); return; }
      store.contentOrigin=`http://127.0.0.1:${info.port}`;
      if(pages)pages.contentOrigin=store.contentOrigin;
      resolve({close:()=>new Promise<void>((done, failed)=>server.close(error=>error?failed(error):done()))});
    });
    server.once('error', error => reject(new Error(`Artifact content server could not bind ${port ? `its saved port ${port}` : 'a local port'}.`, { cause: error })));
  });
}

export interface TenantContentAuth {
  isAllowedHost: (host: string) => boolean;
  trustedOrigins: () => string[];
  resolveRequestAuth: (c: Context) => { authenticated: boolean; user: { id: string } | null };
  getTenantStores: (userId: string) => {
    artifacts: ArtifactStore;
    pages: PageStore;
    observerHidden: ObserverHidden;
  } | null;
}

function serveBundleAsset(c: Context, store: ArtifactStore, id: string, revision: string, path: string, frameAncestors: string) {
  let contentOriginForCsp = "'self'";
  if (store.contentOrigin) {
    try {
      contentOriginForCsp = new URL(store.contentOrigin).origin;
    } catch {
      contentOriginForCsp = "'self'";
    }
  }
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'unsafe-inline' ${contentOriginForCsp}; style-src 'unsafe-inline' ${contentOriginForCsp}; img-src data: ${contentOriginForCsp}; media-src ${contentOriginForCsp}; font-src ${contentOriginForCsp}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts; frame-ancestors 'self' ${frameAncestors}`,
  );
  try {
    const data = store.content(id, revision, path);
    c.header('Content-Type', data.mime);
    c.header('Accept-Ranges', 'bytes');
    const range = c.req.header('range');
    if (range) {
      const m = range.match(/^bytes=(\d*)-(\d*)$/);
      const length = data.bytes.length;
      if (!m || (!m[1] && !m[2])) {
        c.header('Content-Range', `bytes */${length}`);
        return c.body(null, 416);
      }
      const start = m[1] ? Number(m[1]) : Math.max(0, length - Number(m[2]));
      const end = m[1] ? (m[2] ? Math.min(Number(m[2]), length - 1) : length - 1) : length - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= length) {
        c.header('Content-Range', `bytes */${length}`);
        return c.body(null, 416);
      }
      c.header('Content-Range', `bytes ${start}-${end}/${length}`);
      c.header('Content-Length', String(end - start + 1));
      return c.body(new Uint8Array(data.bytes.subarray(start, end + 1)), 206);
    }
    const theme = c.req.query('theme');
    const figureToken = c.req.query('boardFigureToken');
    if (/^text\/html/i.test(data.mime) && (theme === 'light' || theme === 'dark' || Boolean(figureToken))) {
      let html = Buffer.from(data.bytes).toString('utf8');
      let head = '';
      if (theme === 'light' || theme === 'dark') {
        const themed = withBoardTheme(html, theme);
        html = themed.html;
        head += themed.head;
      }
      if (figureToken) head += FIGURE_SELECTION_SCRIPT;
      return c.body(injectAfterHead(html, head));
    }
    c.header('Content-Length', String(data.bytes.length));
    return c.body(new Uint8Array(data.bytes));
  } catch {
    return c.text('Unavailable', 404);
  }
}

/**
 * Authenticated, tenant-isolated sandboxed content routes for `MB_AUTH_MODE=oauth`.
 * Every request is gated by the signed HttpOnly session cookie and reads ONLY from that user's
 * isolated `PageStore`/`ArtifactStore`. Never exposes host local pages or another tenant's data.
 */
export function registerTenantContentRoutes(app: Hono, auth: TenantContentAuth): void {
  const frameAncestors = () => [...new Set(auth.trustedOrigins())].join(' ');

  const requireTenantStores = (c: Context) => {
    const host = c.req.header('host') ?? (() => { try { return new URL(c.req.url).host; } catch { return ''; } })();
    if (!auth.isAllowedHost(host)) {
      return { error: c.text('Unavailable', 403) as Response, stores: null };
    }
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'private, no-store');

    const session = auth.resolveRequestAuth(c);
    if (!session.authenticated || !session.user) {
      return { error: c.text('Authentication required', 401) as Response, stores: null };
    }
    const stores = auth.getTenantStores(session.user.id);
    if (!stores) {
      return { error: c.text('Unavailable', 404) as Response, stores: null };
    }
    return { error: null, stores };
  };

  app.get('/tenant-content/pages/:id/:version', async c => {
    const { error, stores } = requireTenantStores(c);
    if (error || !stores) return error!;
    const id = c.req.param('id');
    if (observerRead(c)) {
      const hidden = await Promise.resolve(stores.observerHidden(`page:${id}`)).catch(() => true);
      if (hidden) return c.text('Unavailable', 403);
    }
    const version = Number(c.req.param('version'));
    let html: string;
    try {
      html = stores.pages.served(id, version);
    } catch {
      return c.text('Unavailable', 404);
    }
    c.header(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self' ${frameAncestors()}`,
    );
    c.header('Content-Type', 'text/html; charset=utf-8');
    const theme = c.req.query('theme');
    return c.body(withPageLinks(html, theme === 'light' || theme === 'dark' ? theme : null, c.req.query('doc') === '1'));
  });

  const handleBundle = async (c: Context, segment: 'bundles' | 'artifacts') => {
    const { error, stores } = requireTenantStores(c);
    if (error || !stores) return error!;
    const id = c.req.param('id') ?? '';
    const revision = c.req.param('revision') ?? '';
    if (!id || !revision) return c.text('Unavailable', 404);
    if (observerRead(c)) {
      const hidden = await Promise.resolve(stores.observerHidden(`artifact:${id}`)).catch(() => true);
      if (hidden) return c.text('Unavailable', 403);
    }
    const prefix = `/tenant-content/${segment}/${id}/${revision}/`;
    let relPath: string;
    try {
      relPath = decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length));
    } catch {
      return c.text('Unavailable', 404);
    }
    return serveBundleAsset(c, stores.artifacts, id, revision, relPath, frameAncestors());
  };

  app.get('/tenant-content/bundles/:id/:revision/*', c => handleBundle(c, 'bundles'));
  app.get('/tenant-content/artifacts/:id/:revision/*', c => handleBundle(c, 'artifacts'));
}
