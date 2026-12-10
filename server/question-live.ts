/*
 * The picture rules a practice step still uses (server/question-practice.ts, owned by the Tutor). #597 removed every
 * check this file ran on decision cards and decide pages (subject, words only, live parts, fidelity, fact consequence):
 * the Board checks no form on a card.
 * - A region is the element that carries data-mb-step="<step>", with everything up to its matching close tag.
 * - A region counts as a picture when it holds an <img>, <picture>, <svg>, <canvas> or <video> whose width/height
 *   attributes do not declare it smaller than 200×120 px (an icon), or a drawn data-mb-screen mock (#316): one that holds
 *   a picture tag or at least 8 element boxes that are not text tags.
 */
const MIN_W = 200, MIN_H = 120;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The HTML of the element tagged data-mb-step="<step>", up to its matching close tag, or null. */
export function regionHtml(html: string, step: string): string | null {
  const open = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\bdata-mb-step\\s*=\\s*["']?${escape(step)}["'\\s>/]`, 'i').exec(html);
  if (!open) return null;
  return elementAt(html, open.index, open[1]);
}

/** The element whose open tag <tag …> starts at `at`, up to its matching close tag (or the end of the HTML). */
function elementAt(html: string, at: number, tag: string): string | null {
  const start = html.indexOf('>', at) + 1;
  if (start <= 0) return null;
  const tags = new RegExp(`<(/?)${escape(tag)}\\b[^>]*>`, 'gi');
  tags.lastIndex = start;
  let depth = 1;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[1] ? -1 : m[0].endsWith('/>') ? 0 : 1;
    if (!depth) return html.slice(at, m.index + m[0].length);
  }
  return html.slice(at);
}

const number = (attrs: string, name: string) => { const m = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+(?:\\.\\d+)?)(?:px)?["']?(?=[\\s>/]|$)`, 'i').exec(attrs); return m ? Number(m[1]) : null; };
/** Tags that only carry text: a box made of them is words, not a drawn screen (#316). */
const TEXT_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'i', 'em', 'strong', 'span', 'br', 'wbr', 'u', 's', 'small', 'mark', 'sub', 'sup', 'a', 'code', 'abbr', 'q', 'cite', 'blockquote', 'font', 'style', 'script', 'template', 'noscript']);
/** A data-mb-screen mock built in HTML needs at least this many element boxes that are not text tags. */
export const MIN_SCREEN_BOXES = 8;
/** True when a data-mb-screen element is drawn: it holds a picture tag or at least MIN_SCREEN_BOXES non-text boxes. */
function drawnScreen(screen: string): boolean {
  const inner = screen.slice(screen.indexOf('>') + 1);
  if (bigPicture(inner)) return true;
  let boxes = 0;
  for (const m of inner.matchAll(/<([a-zA-Z][\w-]*)\b/g)) if (!TEXT_TAGS.has(m[1].toLowerCase()) && ++boxes >= MIN_SCREEN_BOXES) return true;
  return false;
}
/** The data-mb-screen elements inside a region, each up to its matching close tag. */
function screens(region: string): string[] {
  return [...region.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*\sdata-mb-screen(?=[\s=>/])[^>]*>/gi)].map(m => elementAt(region, m.index!, m[1])).filter((el): el is string => el !== null);
}
/** True when the region shows a picture or a drawn screen (see the rules above). */
export function hasPicture(region: string): boolean {
  return screens(region).some(drawnScreen) || bigPicture(region);
}
/** True when the HTML holds an <img>, <picture>, <svg>, <canvas> or <video> not declared smaller than 200×120 px. */
function bigPicture(html: string): boolean {
  for (const m of html.matchAll(/<(img|picture|svg|canvas|video)\b([^>]*)>/gi)) {
    const w = number(m[2], 'width'), h = number(m[2], 'height');
    if ((w === null || w >= MIN_W) && (h === null || h >= MIN_H)) return true;
  }
  return false;
}

 
export const PICTURE_FIDELITY = 'QUESTION_PICTURE_FIDELITY';
export const FIDELITIES = ['real', 'variant', 'drawing'] as const;
export const MIN_WHY = 20;
const VARIANT_LABEL = /\b(?:mock|maquette)/i;
const VOID_TAGS = new Set(['img', 'source', 'br', 'hr', 'input', 'meta', 'link', 'wbr', 'area', 'base', 'col', 'embed', 'track', 'param']);

/** The HTML with comments, scripts, styles and templates blanked out, same length, so indexes still match. */
function inert(html: string): string {
  return html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, m => ' '.repeat(m.length));
}
/** The value of one attribute in an open tag's attributes: its text, '' when present without a value, or null. */
function attribute(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${escape(name)}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=[\\s/>]|$)`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}
interface Pictured { at: number; tag: string }
/** The pictures a decision region holds, by the index of their open tag. */
function pictures(region: string): Pictured[] {
  const found: Pictured[] = [];
  for (const m of region.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[1].toLowerCase(), attrs = m[2];
    const media = ['img', 'picture', 'svg', 'canvas', 'video'].includes(tag);
    const small = media && ((n => n !== null && n < MIN_W)(number(attrs, 'width')) || (n => n !== null && n < MIN_H)(number(attrs, 'height')));
    if (attribute(attrs, 'data-mb-screen') !== null) found.push({ at: m.index!, tag: `${tag} data-mb-screen` });
    else if ((media && !small) || tag === 'pre' || tag === 'table') found.push({ at: m.index!, tag });
  }
  return found;
}

/** What is wrong with the fidelity declarations of one region, as short phrases; empty when it is right. */
export function regionFidelity(step: string, regionHtml: string): string[] {
  const region = inert(regionHtml);
  const declared = [...region.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)].flatMap(m => {
    const value = attribute(m[2], 'data-mb-fidelity');
    if (value === null) return [];
    const tag = m[1].toLowerCase(), self = VOID_TAGS.has(tag) || m[0].endsWith('/>');
    const element = self ? m[0] : elementAt(region, m.index!, m[1]) ?? m[0];
    return [{ at: m.index!, end: m.index! + element.length, tag, value: value.trim().toLowerCase(), why: attribute(m[2], 'data-mb-why') }];
  });
  const problems: string[] = [];
  const bare = pictures(region).filter(picture => !declared.some(d => d.at <= picture.at && picture.at < d.end));
  if (bare.length) {
    const names = [...new Set(bare.map(picture => `<${picture.tag}>`))];
    problems.push(`region "${step}": ${bare.length} picture${bare.length > 1 ? 's' : ''} (${names.join(', ')}) without data-mb-fidelity`);
  }
  for (const d of declared) {
    if (!(FIDELITIES as readonly string[]).includes(d.value)) problems.push(`region "${step}": data-mb-fidelity="${d.value}" on <${d.tag}> is not real, variant or drawing`);
    else if (d.value === 'drawing' && (d.why ?? '').trim().length < MIN_WHY) problems.push(`region "${step}": the drawing <${d.tag}> has no data-mb-why of ${MIN_WHY} characters or more`);
  }
  const text = region.replace(/<[^>]*>/g, ' ');
  if (declared.some(d => d.value === 'variant') && !VARIANT_LABEL.test(text)) problems.push(`region "${step}": a variant has no visible label « mock on the real screen » (or « maquette sur ton vrai écran »)`);
  return problems;
}

const FIDELITY_RULE = [
  'Rule: real = a capture of the real screen, or the real record (request, response, row, file); a chart of real data is real too: the word says where the content comes from, not how the image is made. variant = the real screen changed to show the target; the region prints « mock on the real screen » (or « maquette sur ton vrai écran »). drawing = only for what the real object cannot show, with data-mb-why="<one sentence of 20 characters or more: what this drawing shows that the real object cannot>". Put data-mb-fidelity on the picture or on an element around it (the region counts). The Board checks the declaration, not the truth: never invent a screen or a name when the real one exists.',
  'Examples:',
  '  <img data-mb-fidelity="real" src="data:image/png;base64,…" alt="Inbox today">',
  '  <figure data-mb-fidelity="variant"><img src="data:image/png;base64,…" alt="Inbox after"><figcaption>Mock on the real screen</figcaption></figure>',
  '  <svg data-mb-fidelity="drawing" data-mb-why="The order of the three loads, which no screen shows">…</svg>',
].join('\n');

const listed = (missing: string[]) => (missing.length > 6 ? [...missing.slice(0, 6), `and ${missing.length - 6} more`] : missing).join('; ');

/**
 * The QUESTION_PICTURE_FIDELITY refusal for the problems regionFidelity found. One text for decision cards and
 * practice steps (#395); `where` adds one line that names the place checked (a practice step).
 */
export function fidelityRefusal(missing: string[], where?: string): string {
  return [
    `${PICTURE_FIDELITY}: each picture in a decision region declares what it is: data-mb-fidelity="real", "variant" or "drawing".`,
    ...(where ? [where] : []),
    `Missing: ${listed(missing)}.`,
    FIDELITY_RULE,
  ].join('\n');
}
