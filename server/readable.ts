/*
 * The readable part of a web page, without a browser and without a dependency (#157): its title, author and date from
 * the page's own metadata, and its article as Markdown (headings, paragraphs, list items, quotes, code). Navigation,
 * headers, footers, forms, scripts and styles are left out. It is only ever text: nothing of the page runs or renders.
 * The Board saves the result through ingest.py, so the raw layer keeps one write path.
 */

export interface Readable { title: string | null; author: string | null; published: string | null; markdown: string }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const attr = (tag: string, name: string) => {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return match ? decodeEntities(match[2] ?? match[3] ?? match[4] ?? '').trim() : null;
};

function meta(html: string, keys: string[]): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop') ?? '').toLowerCase();
    if (keys.includes(key)) { const value = attr(tag, 'content'); if (value) return value; }
  }
  return null;
}

const clean = (value: string | null | undefined, max: number) => {
  const text = value ? decodeEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, max) : null;
};

/** A date the page states, as YYYY-MM-DD. */
function day(value: string | null): string | null {
  const match = value ? /(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function jsonLd(html: string): { author: string | null; published: string | null; title: string | null } {
  const out = { author: null as string | null, published: null as string | null, title: null as string | null };
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value = JSON.parse(match[1]);
      for (const item of [value, ...(Array.isArray(value) ? value : []), ...(Array.isArray(value?.['@graph']) ? value['@graph'] : [])]) {
        if (!item || typeof item !== 'object') continue;
        const author = Array.isArray(item.author) ? item.author : item.author ? [item.author] : [];
        const names = author.map((a: unknown) => typeof a === 'string' ? a : (a as { name?: unknown })?.name).filter((a: unknown): a is string => typeof a === 'string');
        out.author ??= names.length ? names.join(', ') : null;
        out.published ??= typeof item.datePublished === 'string' ? item.datePublished : null;
        out.title ??= typeof item.headline === 'string' ? item.headline : null;
      }
    } catch { /* Not JSON: the page's other metadata still counts. */ }
  }
  return out;
}

const DROPPED = ['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'textarea', 'figure', 'picture', 'video', 'audio'];

/** The article's part of the page: `<article>`, else `<main>`, else `<body>`, else everything. */
function articleOf(html: string): string {
  for (const tag of ['article', 'main', 'body']) {
    const open = new RegExp(`<${tag}\\b[^>]*>`, 'i').exec(html);
    if (!open) continue;
    const close = html.toLowerCase().lastIndexOf(`</${tag}>`);
    if (close > open.index) return html.slice(open.index + open[0].length, close);
  }
  return html;
}

/** HTML to Markdown, prose only. */
export function htmlToMarkdown(html: string): string {
  let body = articleOf(html).replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of DROPPED) body = body.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}\\s*>`, 'gi'), ' ').replace(new RegExp(`<${tag}\\b[^>]*/?>`, 'gi'), ' ');
  const pres: string[] = [];
  body = body.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_, inner: string) => { pres.push(decodeEntities(inner.replace(/<[^>]*>/g, ''))); return `\n\n\u0000PRE${pres.length - 1}\u0000\n\n`; });
  body = body
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, level: string, inner: string) => `\n\n${'#'.repeat(Number(level))} ${inner.replace(/\s+/g, ' ')}\n\n`)
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/li\s*>/gi, '\n')
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote\s*>/gi, (_, inner: string) => `\n\n> ${inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n`)
    .replace(/<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_, href: string, inner: string) => {
      const text = inner.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      return text ? `[${text.replace(/[[\]]/g, '')}](${href.replace(/[()\s]/g, encodeURIComponent)})` : '';
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, __, inner: string) => { const text = inner.replace(/<[^>]*>/g, '').trim(); return text ? `**${text}**` : ''; })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_, inner: string) => { const text = inner.replace(/<[^>]*>/g, '').replace(/`/g, ''); return text.trim() ? `\`${text}\`` : ''; })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|table|tr|ul|ol|dl|dd|dt|h[1-6]|hr)\b[^>]*>/gi, '\n\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  const text = decodeEntities(body)
    .split('\n').map(line => line.replace(/[ \t ]+/g, ' ').trim()).join('\n')
    .replace(/^- *$/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  return text.replace(/\u0000PRE(\d+)\u0000/g, (_, index: string) => `\`\`\`\n${pres[Number(index)].replace(/\n+$/, '')}\n\`\`\``);
}

export function readable(html: string): Readable {
  const ld = jsonLd(html);
  const title = clean(meta(html, ['og:title', 'twitter:title']) ?? ld.title ?? /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1], 300);
  const author = clean(meta(html, ['author', 'article:author', 'parsely-author', 'sailthru.author', 'dc.creator']) ?? ld.author, 200);
  const published = day(meta(html, ['article:published_time', 'datepublished', 'date', 'dc.date', 'parsely-pub-date', 'pubdate', 'publish-date']) ?? ld.published
    ?? /<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ?? null);
  return { title, author: author && !/^https?:\/\//.test(author) ? author : null, published, markdown: htmlToMarkdown(html) };
}
