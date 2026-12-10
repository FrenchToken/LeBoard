import { boardPeekRequest, filePeekRequest, type SourcePeekRequest } from './source-peek';

export interface CanvasOption { id: string; label: string; partId?: string }

export function canvasPeekRequest(message: unknown): SourcePeekRequest | null {
  if (!message || typeof message !== 'object') return null;
  const { type, href, file, line, quote } = message as Record<string, unknown>;
  if (type !== 'board:peek') return null;
  const passage = typeof quote === 'string' ? quote.trim().slice(0, 2000) || undefined : undefined;
  if (typeof file === 'string' && file.startsWith('/') && file.length <= 4096) {
    const target = filePeekRequest(`file://${file.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F')}`, passage);
    if (!target) return null;
    const number = typeof line === 'number' || typeof line === 'string' && /^[1-9]\d*$/.test(line) ? Number(line) : NaN;
    return { ...target, line: Number.isSafeInteger(number) && number > 0 ? number : target.line };
  }
  if (typeof href !== 'string' || href.length > 4096) return null;
  return filePeekRequest(href, passage) ?? boardPeekRequest(href, passage);
}

/**
 * Unified, isolated rendering builder for agent HTML/SVG canvases (<BoardCanvas>).
 *
 * Security invariant (never weakened):
 * - `static` mode runs with `sandbox="allow-same-origin"` and NO scripts (CSP `default-src 'none'`).
 * - `live` mode runs with `sandbox="allow-scripts"` and NO `allow-same-origin` (opaque origin; zero
 *   access to the Board DOM, storage or cookies). Height and theme flow strictly via `postMessage`.
 *
 * Theme invariant (#589 + Lot 1):
 * - Both modes explicitly inject `data-theme` and `color-scheme` from the Board's active theme
 *   (independent of OS `prefers-color-scheme`) and keep `html, body { background: transparent }`
 *   so agent figures never paste a white rectangle onto the Board's warm paper ground.
 * - #590 parity: `@media (prefers-color-scheme: …)` queries inside agent HTML are rewritten so the Board theme
 *   always wins over the Mac theme (same rule as `withBoardTheme` in `server/artifact-content.ts`).
 *
 * Media invariant: images and media load only from `data:`, `blob:` and, when given, one loopback HTTP origin
 * (the Board's own local server). Every other source stays blocked by `default-src 'none'`.
 */

export const CANVAS_PROTOCOL = 'master-board.canvas/1';

export const DARK_FIGURE_PAPER = '#d2cfc5';

export type BoardTheme = 'light' | 'dark';
export type BoardCanvasMode = 'static' | 'live';

export interface BoardCanvasTokens {
  bg: string;
  surface: string;
  surfaceMuted: string;
  text: string;
  text2: string;
  text3: string;
  line: string;
  line2: string;
  accent: string;
  accentSoft: string;
  signal: string;
  live: string;
  liveSoft: string;
  danger: string;
  dangerSoft: string;
  caution: string;
  cautionSoft: string;
  radius: string;
  font: string;
  mono: string;
}

export const DEFAULT_CANVAS_TOKENS: Record<BoardTheme, BoardCanvasTokens> = {
  light: {
    bg: '#f5f4f0',
    surface: '#ffffff',
    surfaceMuted: '#f1efea',
    text: '#1d1b18',
    text2: '#57534c',
    text3: '#5f5a52',
    line: 'rgba(60, 48, 30, .1)',
    line2: 'rgba(60, 48, 30, .17)',
    accent: '#b5401a',
    accentSoft: 'rgba(232, 87, 42, .11)',
    signal: '#e8572a',
    live: '#2e9d6a',
    liveSoft: 'rgba(46, 157, 106, .12)',
    danger: '#d33a3a',
    dangerSoft: 'rgba(211, 58, 58, .09)',
    caution: '#b7791f',
    cautionSoft: 'rgba(183, 121, 31, .11)',
    radius: '8px',
    font: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    mono: '"SF Mono", ui-monospace, Menlo, monospace',
  },
  dark: {
    bg: '#1c1b19',
    surface: '#232220',
    surfaceMuted: '#272623',
    text: '#eeeae3',
    text2: '#aba59b',
    text3: '#a19b91',
    line: 'rgba(255, 245, 230, .08)',
    line2: 'rgba(255, 245, 230, .15)',
    accent: '#ff6b3d',
    accentSoft: 'rgba(255, 107, 61, .14)',
    signal: '#ff6b3d',
    live: '#3fbf83',
    liveSoft: 'rgba(63, 191, 131, .14)',
    danger: '#f06464',
    dangerSoft: 'rgba(240, 100, 100, .14)',
    caution: '#e2a93b',
    cautionSoft: 'rgba(226, 169, 59, .14)',
    radius: '8px',
    font: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    mono: '"SF Mono", ui-monospace, Menlo, monospace',
  },
};

/** Exact iframe sandbox attribute for each mode. Never combines allow-scripts + allow-same-origin. */
export function sandboxForMode(mode: BoardCanvasMode): string {
  return mode === 'live' ? 'allow-scripts' : 'allow-same-origin';
}

/** Small CSS kit in the Board's tokens for agent figures; zero destructive overrides on radius or headings. */
export const CANVAS_KIT_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;color:var(--fg);font:15px/1.5 var(--font);-webkit-font-smoothing:antialiased}
.v-cols{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:12px}
.v-box{border:1px solid var(--line);border-radius:var(--r-control);padding:10px 12px;background:var(--surface)}
.v-big{font-size:30px;font-weight:650;line-height:1.15}
.v-time{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;position:relative;margin:6px 0}
.v-time>div{position:relative;padding:18px 10px 0 0;border-top:2px solid var(--line)}
.v-time>div::before{content:"";position:absolute;top:-7px;left:0;width:12px;height:12px;border-radius:50%;background:var(--line)}
.v-time>.on{border-top-color:var(--accent)}
.v-time>.on::before{background:var(--accent)}
.v-bar{display:grid;grid-template-columns:minmax(90px,1fr) 3fr auto;gap:10px;align-items:center;margin:6px 0}
.v-bar i{display:block;height:14px;border-radius:4px;background:linear-gradient(90deg,var(--accent) calc(var(--v)*100%),color-mix(in srgb,var(--line) 45%,transparent) 0)}
.v-table{width:100%;border-collapse:collapse}
.v-table td,.v-table th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left}
.v-table th{color:var(--muted);font-weight:500}
.v-screen{border:1px solid var(--line);border-radius:var(--r-control);overflow:hidden;background:var(--surface)}
.v-screen>header{padding:6px 10px;border-bottom:1px solid var(--line);color:var(--muted);font-size:14px}
.v-screen>div{padding:12px}
.v-code{font:14px/1.5 var(--mono);white-space:pre-wrap;margin:0}
[data-obs-id]{cursor:pointer;transition:outline-color 120ms ease,box-shadow 120ms ease}
[data-obs-id].mb-obs-selected{outline:2px solid var(--live);outline-offset:2px;box-shadow:0 0 0 3px var(--live-soft)}
.mb-lasso-svg{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999}
`.trim();

function tokenCssVars(theme: BoardTheme, tokens: BoardCanvasTokens): string {
  return [
    `color-scheme:${theme}`,
    `--bg:${tokens.bg}`,
    `--canvas:${tokens.bg}`,
    `--surface:${tokens.surface}`,
    `--surface-muted:${tokens.surfaceMuted}`,
    `--fg:${tokens.text}`,
    `--text:${tokens.text}`,
    `--text-2:${tokens.text2}`,
    `--text-3:${tokens.text3}`,
    `--ink:${tokens.text}`,
    `--ink-2:${tokens.text2}`,
    `--ink-3:${tokens.text3}`,
    `--muted:${tokens.text3}`,
    `--line:${tokens.line}`,
    `--line-2:${tokens.line2}`,
    `--accent:${tokens.accent}`,
    `--accent-soft:${tokens.accentSoft}`,
    `--signal:${tokens.signal}`,
    `--live:${tokens.live}`,
    `--live-soft:${tokens.liveSoft}`,
    `--ok:${tokens.live}`,
    `--good:${tokens.live}`,
    `--danger:${tokens.danger}`,
    `--danger-soft:${tokens.dangerSoft}`,
    `--bad:${tokens.danger}`,
    `--caution:${tokens.caution}`,
    `--caution-soft:${tokens.cautionSoft}`,
    `--warn:${tokens.caution}`,
    `--r-control:${tokens.radius}`,
    `--font:${tokens.font}`,
    `--font-sans:${tokens.font}`,
    `--mono:${tokens.mono}`,
    `--font-mono:${tokens.mono}`,
  ].join(';');
}

function liveBridgeScript(slotId: string): string {
  const safeSlot = JSON.stringify(slotId);
  const safeProto = JSON.stringify(CANVAS_PROTOCOL);
  return `<script>(function(){
var P=${safeProto},S=${safeSlot};
function report(){
  // Content height only: scrollHeight never drops below the frame's own height, so a frame could never shrink.
  var h=Math.ceil(Math.max(document.body?document.body.getBoundingClientRect().height:0,document.documentElement.getBoundingClientRect().height));
  if(h>0)parent.postMessage({protocol:P,slot:S,type:'height',height:h},'*');
}
window.addEventListener('load',report);
document.addEventListener('click',function(e){
  var a=e.target instanceof Element&&e.target.closest('a');
  if(!a)return;
  var href=a.getAttribute('href'),file=a.getAttribute('data-peek-file');
  if(!file&&!(href&&/^(?:file:\\/\\/\\/|\\/(?:artifacts|sources)\\/)/.test(href)))return;
  e.preventDefault();
  parent.postMessage({type:'board:peek',href:href,file:file,line:a.getAttribute('data-peek-line'),quote:a.getAttribute('data-peek-quote')},'*');
},true);
if(typeof ResizeObserver!=='undefined'){new ResizeObserver(report).observe(document.documentElement);}
// 0 ms semantic lasso & click hit-test for [data-obs-id] elements inside sandboxed BoardCanvas
(function(){
  var selected=new Set(),dragging=false,pts=[],moved=false,svg=null;
  function ensureSvg(){
    if(svg)return svg;
    svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('class','mb-lasso-svg');
    document.body.appendChild(svg);
    return svg;
  }
  function inPoly(pt,poly){
    if(poly.length<3)return false;
    var inside=false;
    for(var i=0,j=poly.length-1;i<poly.length;j=i++){
      var xi=poly[i].x,yi=poly[i].y,xj=poly[j].x,yj=poly[j].y;
      if(((yi>pt.y)!==(yj>pt.y))&&(pt.x<((xj-xi)*(pt.y-yi))/(yj-yi||1e-9)+xi))inside=!inside;
    }
    return inside;
  }
  function emit(source){
    var nodes=document.querySelectorAll('[data-obs-id]');
    var items=[],ids=[],dv=document.documentElement.getAttribute('data-data-version')||null,series=null;
    nodes.forEach(function(n){
      var id=n.getAttribute('data-obs-id');if(!id)return;
      var on=selected.has(id);
      n.classList.toggle('mb-obs-selected',on);
      if(!on)return;
      if(ids.indexOf(id)>=0)return;
      ids.push(id);
      var s=n.getAttribute('data-obs-series');if(s&&!series)series=s;
      var d=n.getAttribute('data-data-version');if(d&&!dv)dv=d;
      var meta=undefined;
      try{var rm=n.getAttribute('data-obs-meta');if(rm)meta=JSON.parse(rm);}catch(_){}
      items.push({obsId:id,key:n.getAttribute('data-obs-key')||undefined,label:n.getAttribute('data-obs-label')||n.getAttribute('aria-label')||id,series:s||undefined,metrics:meta});
    });
    parent.postMessage({protocol:P,slot:S,type:'obs-select',obsIds:ids,items:items,dataVersion:dv,series:series,source:source},'*');
  }
  document.addEventListener('pointerdown',function(e){
    if(e.button!==0||!document.querySelector('[data-obs-id]'))return;
    if(e.target instanceof Element&&e.target.closest('button,input,select,textarea,a'))return;
    dragging=true;moved=false;pts=[{x:e.clientX,y:e.clientY}];
  });
  document.addEventListener('pointermove',function(e){
    if(!dragging)return;
    var pt={x:e.clientX,y:e.clientY};
    if(Math.hypot(pt.x-pts[0].x,pt.y-pts[0].y)>10)moved=true;
    pts.push(pt);
    if(moved){
      var d=pts.map(function(p,i){return(i===0?'M':'L')+' '+p.x.toFixed(1)+' '+p.y.toFixed(1);}).join(' ');
      ensureSvg().innerHTML='<path d="'+d+'" fill="rgba(16,185,129,0.12)" stroke="#10b981" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>';
    }
  });
  document.addEventListener('pointerup',function(e){
    if(!dragging)return;dragging=false;
    if(svg)svg.innerHTML='';
    if(moved){
      var minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9;
      pts.forEach(function(p){if(p.x<minX)minX=p.x;if(p.x>maxX)maxX=p.x;if(p.y<minY)minY=p.y;if(p.y>maxY)maxY=p.y;});
      var next=new Set();
      document.querySelectorAll('[data-obs-id]').forEach(function(n){
        var id=n.getAttribute('data-obs-id');if(!id)return;
        var r=n.getBoundingClientRect();
        if(r.right<minX||r.left>maxX||r.bottom<minY||r.top>maxY)return;
        var c={x:(r.left+r.right)/2,y:(r.top+r.bottom)/2};
        var hit=inPoly(c,pts)||pts.some(function(p){return p.x>=r.left&&p.x<=r.right&&p.y>=r.top&&p.y<=r.bottom;});
        if(hit)next.add(id);
      });
      if(next.size>0){selected=next;emit('lasso');}
    }else if(e.target instanceof Element){
      var node=e.target.closest('[data-obs-id]');
      if(node){
        var id=node.getAttribute('data-obs-id');
        if(id){if(selected.has(id))selected.delete(id);else selected.add(id);emit('click');}
      }
    }
  });
})();
window.addEventListener('message',function(e){
  var d=e&&e.data;if(!d||d.protocol!==P||d.slot!==S)return;
  if(d.type==='theme'&&d.theme){
    document.documentElement.dataset.theme=d.theme;
    document.documentElement.style.colorScheme=d.theme;
    if(d.vars&&typeof d.vars==='object'){for(var k in d.vars)document.documentElement.style.setProperty(k,d.vars[k]);}
    report();
  }
});
setTimeout(report,0);
})();</script>`;
}

/**
 * #590 parity: the Board theme wins over the OS theme inside agent HTML. A query for the Board theme always matches
 * (`min-width: 0px`); a query for the other theme never matches (`max-width: -1px`).
 */
export function rewriteColorSchemeQueries(html: string, theme: BoardTheme): string {
  const other: BoardTheme = theme === 'dark' ? 'light' : 'dark';
  return html
    .replace(new RegExp(`prefers-color-scheme\\s*:\\s*${theme}`, 'gi'), 'min-width: 0px')
    .replace(new RegExp(`prefers-color-scheme\\s*:\\s*${other}`, 'gi'), 'max-width: -1px');
}

/** Same rewrite, under the name the cross-theme engine uses. */
export const rewritePrefersColorScheme = rewriteColorSchemeQueries;

/**
 * A script for the top of a framed document's `<head>`: it sets `data-theme` and rewrites each `prefers-color-scheme`
 * query that the page's scripts pass to `window.matchMedia`, with the same rule as the CSS rewrite. So a chart that asks
 * `matchMedia('(prefers-color-scheme: dark)')` gets the Board theme, not the Mac theme. The returned list never changes.
 */
export function boardThemeScript(theme: BoardTheme): string {
  const other: BoardTheme = theme === 'dark' ? 'light' : 'dark';
  return `<script>document.documentElement.dataset.theme='${theme}';(function(){var m=window.matchMedia;if(typeof m!=='function')return;`
    + `window.matchMedia=function(q){return m.call(window,String(q).replace(/prefers-color-scheme\\s*:\\s*${theme}/gi,'min-width: 0px').replace(/prefers-color-scheme\\s*:\\s*${other}/gi,'max-width: -1px'));};})();</script>`;
}

/**
 * The Board tokens for a framed document. `color-scheme` stays on `:root` (#589: the document and its frame must name
 * the same scheme). The other tokens sit in `:where(:root)`, with zero specificity: a page that defines its own `--bg` or
 * `--ink` keeps them, and a page that only uses them gets the Board's values.
 */
export function boardThemeStyle(theme: BoardTheme, tokens?: Partial<BoardCanvasTokens>): string {
  const vars = Object.entries(canvasThemeVars(theme, tokens)).map(([name, value]) => `${name}:${value}`).join(';');
  // A framed page sits on the Board's paper, whatever its own CSS says (his rule since 20/11: no white block).
  const bg = { ...DEFAULT_CANVAS_TOKENS[theme], ...tokens }.bg;
  return `<style data-board-theme>:root{color-scheme:${theme}}:where(:root){${vars}}:root{--paper:${bg}!important}html,body{background:${bg}!important}</style>`;
}

/** Everything a framed document gets in its `<head>` for the Board theme: the script, then the tokens. */
export function boardCanvasThemeHead(theme: BoardTheme, tokens?: Partial<BoardCanvasTokens>): string {
  return boardThemeScript(theme) + boardThemeStyle(theme, tokens);
}

/**
 * The cross-theme engine for documents served by the content server (pages, figures, artifacts): the CSS media queries
 * are rewritten, and `head` must go right after `<head>` (see `injectAfterHead`).
 */
export function applyBoardCanvasTheme(html: string, theme: BoardTheme, tokens?: Partial<BoardCanvasTokens>): { html: string; head: string } {
  return { html: rewriteColorSchemeQueries(html, theme), head: boardCanvasThemeHead(theme, tokens) };
}

/** After `<head>`, or after the doctype: a script before the doctype would put the page in quirks mode. */
export function injectAfterHead(html: string, head: string): string {
  const at = /<head[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  return at ? html.slice(0, at.index + at[0].length) + head + html.slice(at.index + at[0].length) : head + html;
}

const LOOPBACK_ORIGIN =/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

/** The media origin when it is strictly a loopback HTTP origin; otherwise `null` (the value is then ignored). */
export function loopbackMediaOrigin(origin: string | null | undefined): string | null {
  return typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin) ? origin : null;
}

/** The canvas CSP for one mode. `default-src 'none'` stays; only images and media may add the loopback origin. */
export function canvasCsp(mode: BoardCanvasMode, mediaOrigin?: string | null): string {
  const origin = loopbackMediaOrigin(mediaOrigin);
  const media = origin
    ? `img-src data: blob: ${origin}; media-src data: blob: ${origin}`
    : 'img-src data: blob:; media-src data: blob:';
  return mode === 'live'
    ? `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; ${media}`
    : `default-src 'none'; style-src 'unsafe-inline'; ${media}`;
}

export interface BuildBoardCanvasInput {
  /** In `static` mode, caller must pass already-sanitized HTML (e.g. via `stillPicture`). */
  html: string;
  mode: BoardCanvasMode;
  theme: BoardTheme;
  tokens?: Partial<BoardCanvasTokens>;
  slotId?: string;
  reducedMotion?: boolean;
  /** The Board's own loopback origin for local images and videos. Anything that is not loopback HTTP is ignored. */
  mediaOrigin?: string;
}

/** Build a complete `srcDoc` HTML document with explicit Board theme, injected `:root` tokens and transparent ground. */
export function buildBoardCanvasDoc({
  html,
  mode,
  theme,
  tokens,
  slotId = 'canvas',
  reducedMotion = false,
  mediaOrigin,
}: BuildBoardCanvasInput): string {
  const merged: BoardCanvasTokens = { ...DEFAULT_CANVAS_TOKENS[theme], ...tokens };
  const csp = canvasCsp(mode, mediaOrigin);
  const motion = reducedMotion
    ? '*,*::before,*::after{animation-duration:0.001ms!important;transition-duration:0.001ms!important}'
    : '';
  const bridge = mode === 'live' ? liveBridgeScript(slotId) : '';
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{${tokenCssVars(theme, merged)}}${CANVAS_KIT_CSS}${motion}</style></head><body>${rewriteColorSchemeQueries(html, theme)}${bridge}</body></html>`;
}

/** CSS variable map pushed over postMessage when the Board's theme switches on a live canvas. */
export function canvasThemeVars(theme: BoardTheme, tokens?: Partial<BoardCanvasTokens>): Record<string, string> {
  const merged: BoardCanvasTokens = { ...DEFAULT_CANVAS_TOKENS[theme], ...tokens };
  return {
    '--bg': merged.bg,
    '--canvas': merged.bg,
    '--surface': merged.surface,
    '--surface-muted': merged.surfaceMuted,
    '--fg': merged.text,
    '--text': merged.text,
    '--text-2': merged.text2,
    '--text-3': merged.text3,
    '--ink': merged.text,
    '--ink-2': merged.text2,
    '--ink-3': merged.text3,
    '--muted': merged.text3,
    '--line': merged.line,
    '--line-2': merged.line2,
    '--accent': merged.accent,
    '--accent-soft': merged.accentSoft,
    '--signal': merged.signal,
    '--live': merged.live,
    '--live-soft': merged.liveSoft,
    '--ok': merged.live,
    '--good': merged.live,
    '--danger': merged.danger,
    '--danger-soft': merged.dangerSoft,
    '--bad': merged.danger,
    '--caution': merged.caution,
    '--caution-soft': merged.cautionSoft,
    '--warn': merged.caution,
    '--r-control': merged.radius,
    '--font': merged.font,
    '--font-sans': merged.font,
    '--mono': merged.mono,
    '--font-mono': merged.mono,
  };
}
