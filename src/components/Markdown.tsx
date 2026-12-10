import { filePeekRequest } from '../../shared/source-peek';
import { parseProbeUri } from '../../shared/artifact-probes';
import { WIKILINK_REGEX_SOURCE } from '../../shared/wikilinks';
import { Fragment, createContext, memo, useContext, useEffect, useMemo, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { ImageOff } from 'lucide-react';
import { useI18n, type Messages } from '../i18n';
import { highlight, isFilePath } from '../lib/highlight';
import { CopyButton } from './Copy';
import { navigate } from '../router';
import { privateName } from '../lib/privateName';
import { ensureCatalogue, refreshCatalogue } from '../lib/catalogue';
import { api } from '../api';
import { isObserver } from '../lib/uiTelemetry';
import { splitMarkdownBlocks } from '../lib/markdownBlocks';
import {
  ReferenceRepository, mayHoldPagePath, mayHoldReference, referencesVersion, resolveIssueUrl, resolvePage, resolveTicket, resolveWikilink, shortTitle,
  subscribeReferences, type Reference,
} from '../lib/references';

/*
 * A deliberately small GitHub-flavoured subset rendered as React elements,
 * plus TeX math. Nothing from the text is injected as HTML: the only markup
 * set directly is KaTeX's own output, rendered untrusted (no links, classes,
 * styles or images from the source). Remote images are never loaded.
 */

type Align = 'left' | 'center' | 'right' | undefined;
type Block =
  | { type: 'code'; lang: string; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: { checked: boolean | null; blocks: Block[] }[] }
  | { type: 'table'; head: string[]; align: Align[]; rows: string[][] }
  | { type: 'math'; tex: string }
  | { type: 'paragraph'; text: string };

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const MATH_OPEN = /^\s{0,3}(\$\$|\\\[)/;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isOrdered = (marker: string) => /\d/.test(marker);

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || ITEM.test(line);
}

function splitRow(row: string): string[] {
  let value = row.trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
  return value.split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
}

/**
 * A table starts here: a row with a pipe, then a delimiter row. Between
 * paragraph lines (`strict`), only when both rows have the same number of
 * cells, as GitHub requires, so a line with a stray pipe stays text.
 */
function tableAt(lines: string[], i: number, strict: boolean): boolean {
  const line = lines[i];
  const next = lines[i + 1];
  if (next === undefined || !line.includes('|') || !TABLE_SEP.test(next) || !next.includes('-')) return false;
  return !strict || splitRow(line).length === splitRow(next).length;
}

/**
 * Display math as its own block: `$$ … $$` or `\[ … \]` opening a line and
 * closing one, with nothing after the closing. A blank line before the
 * closing (TeX forbids one in math) or text after it leaves the lines to the
 * paragraph, where the same delimiters still render inline. An unclosed
 * opening (an answer still being written) stays plain text.
 */
function mathAt(lines: string[], i: number): { tex: string; next: number } | null {
  const open = MATH_OPEN.exec(lines[i]);
  if (!open) return null;
  const close = open[1] === '$$' ? '$$' : '\\]';
  const first = lines[i].slice(open[0].length);
  for (let j = i; j < lines.length; j += 1) {
    const line = j === i ? first : lines[j];
    if (j > i && !line.trim()) return null;
    const at = line.indexOf(close);
    if (at < 0) continue;
    if (line.slice(at + close.length).trim()) return null;
    const tex = (j === i ? first.slice(0, at) : [first, ...lines.slice(i + 1, j), line.slice(0, at)].join('\n')).trim();
    return tex ? { tex, next: j + 1 } : null;
  }
  return null;
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) { body.push(lines[i]); i += 1; }
      i += 1;
      blocks.push({ type: 'code', lang: fence[2], text: body.join('\n') });
      continue;
    }

    const math = mathAt(lines, i);
    if (math) { blocks.push({ type: 'math', tex: math.tex }); i = math.next; continue; }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    if (HR.test(line)) { blocks.push({ type: 'hr' }); i += 1; continue; }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        const quote = QUOTE.exec(lines[i]);
        inner.push(quote ? quote[1] : lines[i]);
        i += 1;
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(inner) });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const base = item[1].length;
      const ordered = isOrdered(item[2]);
      const start = ordered ? Number.parseInt(item[2], 10) : 1;
      const raw: { offset: number; lines: string[] }[] = [];
      while (i < lines.length) {
        const current = lines[i];
        const next = ITEM.exec(current);
        if (next && next[1].length <= base + 1 && isOrdered(next[2]) === ordered) {
          raw.push({ offset: next[1].length + next[2].length + 1, lines: [next[3]] });
          i += 1;
          continue;
        }
        const last = raw[raw.length - 1];
        if (!current.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j += 1;
          if (j < lines.length) {
            const ahead = ITEM.exec(lines[j]);
            const sameList = ahead && ahead[1].length <= base + 1 && isOrdered(ahead[2]) === ordered;
            if (sameList || indentOf(lines[j]) > base + 1) { last.lines.push(''); i += 1; continue; }
          }
          break;
        }
        if (indentOf(current) > base) {
          last.lines.push(current.slice(Math.min(indentOf(current), last.offset)));
          i += 1;
          continue;
        }
        if (startsBlock(current)) break;
        last.lines.push(current.trim());
        i += 1;
      }
      blocks.push({
        type: 'list',
        ordered,
        start,
        items: raw.map(entry => {
          const first = entry.lines[0];
          const task = /^\[([ xX])\]\s+/.exec(first);
          const content = task ? [first.slice(task[0].length), ...entry.lines.slice(1)] : entry.lines;
          return { checked: task ? task[1].toLowerCase() === 'x' : null, blocks: parseBlocks(content) };
        }),
      });
      continue;
    }

    if (tableAt(lines, i, false)) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map<Align>(cell =>
        cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : undefined);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(splitRow(lines[i])); i += 1; }
      blocks.push({ type: 'table', head, align, rows });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i += 1;
    // A table or a display formula may follow a paragraph line directly, as models often write them.
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !tableAt(lines, i, true) && !mathAt(lines, i)) { paragraph.push(lines[i].trim()); i += 1; }
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
  }
  return blocks;
}

/**
 * An optional, caller-owned reading of link targets the default rules refuse
 * (a native document's own files and section anchors). `null`: the default
 * rule applies. Never used for images, never for raw HTML.
 */
export type LinkTarget = { kind: 'external' | 'fragment'; href: string } | { kind: 'missing'; note: string };
export type LinkResolver = (href: string) => LinkTarget | null;

/** Set by a page whose text can name files it knows how to open: a chat, about its own folder. */
export const OpenFileContext = createContext<((path: string) => void) | null>(null);

/** Interface words of the renderer (code bar, image placeholder, task boxes); the text itself is never translated. */
type Words = Messages['markdown'] & { resolveLink?: LinkResolver; openFile?: (path: string) => void; repository?: string | null; inLink?: boolean };

/** A link's own label: a reference inside it stays text (a link never holds another link). */
const linkWords = (words: Words): Words => (words.inLink ? words : { ...words, inLink: true });

function FileLink({ path, open, label, children }: { path: string; open: (path: string) => void; label: string; children: ReactNode }) {
  return <button type="button" className="md-code md-file" data-file-path={path} title={label} onClick={() => open(path)}>{children}</button>;
}

interface Rule {
  pattern: RegExp;
  render: (match: RegExpExecArray, key: string, words: Words) => ReactNode;
}

function safeHref(url: string): string | null {
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="md-link" href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
}

/**
 * A place on this same page (only ever from a caller's resolver): a plain
 * click or Enter moves there and gives it focus, keeping the address in step;
 * a modified or middle click is left to the browser (new tab, new window).
 */
function FragmentLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="md-link" href={href} onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = document.getElementById(href.slice(1));
      if (!target) return;
      event.preventDefault();
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      target.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
      window.history.replaceState(window.history.state, '', href);
    }}>{children}</a>
  );
}

const SOURCE_LINK = /^\/sources\/[a-z0-9][a-z0-9-]{0,159}(?:#\S*)?$/i;

/** A Board address (a raw source and its passage): the router opens it; a modified click is the browser's. */
function BoardLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="md-link md-link--source" href={href} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }}>{children}</a>;
}

const plainClick = (event: MouseEvent) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * #358: a known ticket or Board page, as GitHub shows an issue reference: `#350` and the title, a link to its Board
 * page. A page path reads as the page's title. The whole title stays in the tooltip.
 */
export function ReferenceChip({ reference }: { reference: Reference }) {
  const title = privateName(reference.title);
  return (
    <a className={`md-ref${reference.kind === 'ticket' && reference.closed ? ' is-closed' : ''}`} href={reference.href} title={title}
      data-ref={reference.kind} onClick={event => { if (!plainClick(event)) return; event.preventDefault(); navigate(reference.href); }}>
      {reference.kind === 'ticket' && <span className="md-ref__n">#{reference.number}</span>}
      <span className={reference.kind === 'page' ? 'md-ref__t md-ref__t--solo' : 'md-ref__t'}>{shortTitle(title)}</span>
    </a>
  );
}

/**
 * Pillar 4: Obsidian-style `[[target]]` / `[[target|alias]]` wikilink chip.
 * Resolved targets navigate directly inside La Régie; unresolved targets show broken/create-new styling
 * and offer 1-click page creation for the owner (read-only in observer mode).
 */
export function WikilinkChip({
  target,
  heading,
  alias,
  repository,
}: {
  target: string;
  heading: string | null;
  alias: string | null;
  repository: string | null;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const resolved = resolveWikilink(target, repository);
  const label = alias?.trim() || (resolved ? shortTitle(privateName(resolved.title)) : target);

  if (resolved) {
    const href = heading ? `${resolved.href}#${encodeURIComponent(heading)}` : resolved.href;
    return (
      <a
        className={`md-wikilink is-resolved${resolved.closed ? ' is-closed' : ''}`}
        href={href}
        data-wikilink-kind={resolved.kind}
        data-wikilink-target={target}
        title={privateName(resolved.title)}
        onClick={event => {
          if (!plainClick(event)) return;
          event.preventDefault();
          event.stopPropagation();
          navigate(href);
        }}
      >
        <span className="md-wikilink__mark" aria-hidden="true">↗</span>
        <span>{label}</span>
      </a>
    );
  }

  const obs = isObserver();
  if (obs) {
    return (
      <span
        className="md-wikilink is-broken is-readonly"
        data-wikilink-broken={target}
        title={fr ? `Page absente : ${target}` : `Unresolved link: ${target}`}
      >
        <span className="md-wikilink__mark" aria-hidden="true">?</span>
        <span>{label}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="md-wikilink is-broken"
      data-wikilink-broken={target}
      title={fr ? `Page absente — cliquer pour créer « ${target} »` : `Page does not exist yet — click to create "${target}"`}
      onClick={async event => {
        event.preventDefault();
        event.stopPropagation();
        try {
          const created = await api.createLibraryPage({ title: target, lang: fr ? 'fr' : 'en' });
          refreshCatalogue();
          navigate(created.url);
        } catch {
          /* ignore */
        }
      }}
    >
      <span className="md-wikilink__mark" aria-hidden="true">+</span>
      <span>{label}</span>
    </button>
  );
}

/** A Board page path (`/artifacts/<id>`), as a chip when the catalogue knows it. */
function pagePath(path: string, key: string, otherwise: () => ReactNode): ReactNode {
  const page = resolveAnyPage(path);
  return page ? <ReferenceChip key={key} reference={page} /> : otherwise();
}

/*
 * KaTeX is loaded on the first formula, as its own chunk served by the board
 * (never a CDN), so pages without math do not carry it. Until it arrives, a
 * formula shows its TeX source.
 */
type Katex = typeof import('katex').default;
let katexLib: Katex | null = null;
let katexLoad: Promise<Katex | null> | null = null;
const katexListeners = new Set<() => void>();
const subscribeMath = (listener: () => void) => { katexListeners.add(listener); return () => { katexListeners.delete(listener); }; };

/** Loads KaTeX once; resolves to `null` (and formulas stay as source) if its chunk cannot be read. */
export function loadMath(): Promise<Katex | null> {
  katexLoad ??= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css').catch(() => undefined),
  ])
    .then(([module]) => { katexLib = module.default; return katexLib; }, () => null)
    .finally(() => katexListeners.forEach(listener => listener()));
  return katexLoad;
}

/*
 * KaTeX output, kept per formula: a streamed answer renders the same formulas
 * again with every new word. Bounded, oldest first out.
 */
const MATH_CACHE = new Map<string, string | null>();
const MATH_CACHE_MAX = 500;

/** The formula as KaTeX markup; `null` if KaTeX itself failed (its own parse errors are shown in place, in red). */
function mathMarkup(katex: Katex, tex: string, display: boolean): string | null {
  const key = `${display ? 'D' : 'I'}${tex}`;
  const cached = MATH_CACHE.get(key);
  if (cached !== undefined) return cached;
  let html: string | null;
  try {
    html = katex.renderToString(tex, {
      displayMode: display, throwOnError: false, trust: false, strict: 'ignore', output: 'htmlAndMathml', maxSize: 50, maxExpand: 1000,
    });
  } catch {
    html = null;
  }
  if (MATH_CACHE.size >= MATH_CACHE_MAX) MATH_CACHE.delete(MATH_CACHE.keys().next().value!);
  MATH_CACHE.set(key, html);
  return html;
}

function MathNode({ tex, display, block = false }: { tex: string; display: boolean; block?: boolean }) {
  const katex = useSyncExternalStore(subscribeMath, () => katexLib, () => katexLib);
  useEffect(() => { if (!katex) void loadMath(); }, [katex]);
  const html = katex ? mathMarkup(katex, tex, display) : null;
  if (html === null) {
    const source = <code className={`md-code${katex ? '' : ' md-math--pending'}`}>{tex}</code>;
    return block ? <div className="md-math md-math--block">{source}</div> : source;
  }
  const Tag = block ? 'div' : 'span';
  return <Tag className={block ? 'md-math md-math--block' : display ? 'md-math md-math--display' : 'md-math'} dangerouslySetInnerHTML={{ __html: html }} />;
}

/*
 * Inline rules: the earliest match wins, and on a tie the first rule listed,
 * so a code span keeps the dollars and backslashes inside it as written.
 * `$…$` is math only on one line, with no space just inside either dollar
 * and no digit after the closing one: "$5 and $10" stays money.
 */
const RULES: Rule[] = [
  {
    pattern: /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g,
    render: (m, key, words) => {
      const text = m[2].trim();
      const probe = !words.inLink ? parseProbeUri(text) : null;
      if (probe) return <BoardLink key={key} href={`/bibliotheque/${encodeURIComponent(probe.artifactId)}?probe=${encodeURIComponent(probe.probeId)}`}>{text}</BoardLink>;
      const page = !words.inLink && /^\/(?:artifacts|bibliotheque)\//.test(text) ? resolvePage(text) : null;
      if (page) return <ReferenceChip key={key} reference={page} />;
      return words.openFile && (isFilePath(text) || filePeekRequest(text))
        ? <FileLink key={key} path={text} open={words.openFile} label={words.openFileTitle(text)}>{text}</FileLink>
        : <code key={key} className="md-code">{text}</code>;
    },
  },
  { pattern: /\\\$/g, render: (_m, key) => <Fragment key={key}>$</Fragment> },
  { pattern: /\$\$(?!\$)([\s\S]+?)\$\$/g, render: (m, key) => <MathNode key={key} tex={m[1].trim()} display /> },
  { pattern: /\\\[([\s\S]+?)\\\]/g, render: (m, key) => <MathNode key={key} tex={m[1].trim()} display /> },
  { pattern: /\\\(([\s\S]+?)\\\)/g, render: (m, key) => <MathNode key={key} tex={m[1].trim()} display={false} /> },
  {
    pattern: /(?<![\\\w$])\$(?=[^\s$])((?:\\[^\n]|[^\\$\n])*?(?:\\[^\s]|[^\s\\$]))\$(?![\d$])/g,
    render: (m, key) => <MathNode key={key} tex={m[1]} display={false} />,
  },
  // A backslash before punctuation writes that character as text (`\*`, `\_`, `\<`), as GitHub reads it.
  { pattern: /\\([!-/:-@[-`{-~])/g, render: (m, key) => <Fragment key={key}>{m[1]}</Fragment> },
  { pattern: /&(lt|gt|amp|quot|#39|nbsp);/g, render: (m, key) => <Fragment key={key}>{ENTITIES[m[1]]}</Fragment> },
  {
    pattern: /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g,
    render: (m, key, words) => {
      const href = safeHref(m[2]);
      const label = <><ImageOff size={13} aria-hidden="true" /> {m[1] || words.image} <span className="md-muted">{words.notLoaded}</span></>;
      return href ? <ExternalLink key={key} href={href}>{label}</ExternalLink> : <span key={key} className="md-image">{label}</span>;
    },
  },
  {
    pattern: new RegExp(WIKILINK_REGEX_SOURCE, 'g'),
    render: (m, key, words) => words.inLink
      ? <Fragment key={key}>{m[3]?.trim() || m[1].trim()}</Fragment>
      : <WikilinkChip key={key} target={m[1].trim()} heading={m[2]?.trim() || null} alias={m[3]?.trim() || null} repository={words.repository ?? null} />,
  },
  {
    pattern: /\[((?:[^[\]]|\[[^\]]*\])+)\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g,
    render: (m, key, words) => {
      const own = words.resolveLink?.(m[2]) ?? null;
      if (own?.kind === 'external') return <ExternalLink key={key} href={own.href}>{inline(m[1], key, linkWords(words))}</ExternalLink>;
      if (own?.kind === 'fragment') return <FragmentLink key={key} href={own.href}>{inline(m[1], key, linkWords(words))}</FragmentLink>;
      if (own?.kind === 'missing') return <span key={key}>{inline(m[1], key, linkWords(words))} <span className="md-muted">({own.note})</span></span>;
      // A citation of a raw source opens its reader at the passage, inside the Board (#157).
      if (SOURCE_LINK.test(m[2])) return <BoardLink key={key} href={m[2]}>{inline(m[1], key, linkWords(words))}</BoardLink>;
      // #697: shared T3 <-> Board probe URI opens the exact probe in La Régie.
      const probeLink = parseProbeUri(m[2]);
      if (probeLink) return <BoardLink key={key} href={`/bibliotheque/${encodeURIComponent(probeLink.artifactId)}?probe=${encodeURIComponent(probeLink.probeId)}`}>{inline(m[1], key, linkWords(words))}</BoardLink>;
      const href = safeHref(m[2]);
      if (!href && words.openFile && (isFilePath(m[2]) || filePeekRequest(m[2]))) return <FileLink key={key} path={m[2]} open={words.openFile} label={words.openFileTitle(m[2])}>{inline(m[1], key, linkWords(words))}</FileLink>;
      return href ? <ExternalLink key={key} href={href}>{inline(m[1], key, linkWords(words))}</ExternalLink> : <span key={key}>{inline(m[1], key, linkWords(words))}</span>;
    },
  },
  { pattern: /<(https?:\/\/[^\s>]+)>/g, render: (m, key, words) => issueOr(m[1], key, words) },
  {
    pattern: /\bartifact:\/\/[^\s<>"'`)\]]+\/probe\/[^\s<>"'`.,;:!?)\]]+/gi,
    render: (m, key, words) => {
      const parsed = words.inLink ? null : parseProbeUri(m[0]);
      return parsed
        ? <BoardLink key={key} href={`/bibliotheque/${encodeURIComponent(parsed.artifactId)}?probe=${encodeURIComponent(parsed.probeId)}`}>{m[0]}</BoardLink>
        : <Fragment key={key}>{m[0]}</Fragment>;
    },
  },
  { pattern: /\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/g, render: (m, key, words) => issueOr(m[0], key, words) },
  // #358: `#350` and `owner/repo#350` of a known ticket; anything else stays as written.
  {
    pattern: /(?<![\w/#&.-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+))?#(\d{1,7})(?![\w-])/g,
    render: (m, key, words) => {
      const ticket = words.inLink ? null : resolveTicket(Number(m[2]), m[1] ?? words.repository ?? null);
      return ticket ? <ReferenceChip key={key} reference={ticket} /> : <Fragment key={key}>{m[0]}</Fragment>;
    },
  },
  // A Board page path in the text, outside a code span.
  {
    pattern: /(?<![\w/.:%-])\/(?:artifacts|bibliotheque)\/[\w%.-]*[\w%-]/g,
    render: (m, key, words) => (words.inLink ? <Fragment key={key}>{m[0]}</Fragment> : pagePath(m[0], key, () => <Fragment key={key}>{m[0]}</Fragment>)),
  },
  {
    pattern: /==(?:\{(amber|blue|green|red|purple)\})?(?=\S)((?:(?!==)[\s\S])*?\S)==/g,
    render: (m, key, words) => {
      const tone = m[1] || 'amber';
      return <mark key={key} className={`md-hl md-hl--${tone}`} data-hl={tone}>{inline(m[2], key, words)}</mark>;
    },
  },
  {
    pattern: /::\{(amber|blue|green|red|purple|gray)\}(?=\S)((?:(?!::)[\s\S])*?\S)::/g,
    render: (m, key, words) => {
      const tone = m[1];
      return <span key={key} className={`md-color md-color--${tone}`} data-color={tone}>{inline(m[2], key, words)}</span>;
    },
  },
  { pattern: /\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__/g, render: (m, key, words) => <strong key={key}>{inline(m[1] ?? m[2] ?? '', key, words)}</strong> },
  { pattern: /~~(?=\S)([\s\S]*?\S)~~/g, render: (m, key, words) => <del key={key}>{inline(m[1], key, words)}</del> },
  {
    pattern: /(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g,
    render: (m, key, words) => <em key={key}>{inline(m[1] ?? m[2] ?? '', key, words)}</em>,
  },
];

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", nbsp: '\u00a0' };

/** A GitHub issue address of a known ticket is its chip; any other address is a plain external link. */
function issueOr(url: string, key: string, words: Words): ReactNode {
  if (words.inLink) return <Fragment key={key}>{url}</Fragment>;
  const reference = resolveIssueUrl(url) ?? resolveBoardUrl(url);
  return reference ? <ReferenceChip key={key} reference={reference} /> : <ExternalLink key={key} href={url}>{url}</ExternalLink>;
}

/** #367: a full address of a Board page (`http://127.0.0.1:47831/artifacts/<id>`) reads as the page title, like its path. */
function resolveBoardUrl(url: string) {
  if (typeof location === 'undefined') return null;
  let address: URL;
  try { address = new URL(url); } catch { return null; }
  const board = address.origin === location.origin || (/^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(address.hostname) && address.port === location.port);
  return board && /^\/(?:artifacts|bibliotheque)\//.test(address.pathname) ? resolveAnyPage(address.pathname) : null;
}

/** `/artifacts/<id>` opens a Board page or a Library entry; the catalogue lists a Library entry under `/bibliotheque/<id>`. */
const resolveAnyPage = (path: string) => resolvePage(path) ?? (path.startsWith('/artifacts/') ? resolvePage(path.replace('/artifacts/', '/bibliotheque/')) : null);

function pushText(out: ReactNode[], text: string, key: string) {
  const parts = text.split('\n');
  parts.forEach((part, index) => {
    if (index > 0) out.push(<br key={`${key}-br${index}`} />);
    if (part) out.push(part);
  });
}

function inline(text: string, key: string, words: Words): ReactNode[] {
  const patterns = RULES.map(rule => new RegExp(rule.pattern.source, rule.pattern.flags));
  const cache: (RegExpExecArray | null | undefined)[] = RULES.map(() => undefined);
  const out: ReactNode[] = [];
  let position = 0;
  let count = 0;
  while (position < text.length) {
    let best = -1;
    let bestMatch: RegExpExecArray | null = null;
    for (let r = 0; r < patterns.length; r += 1) {
      let match = cache[r];
      if (match === undefined || (match !== null && match.index < position)) {
        patterns[r].lastIndex = position;
        match = patterns[r].exec(text);
        cache[r] = match;
      }
      if (match && (bestMatch === null || match.index < bestMatch.index)) { best = r; bestMatch = match; }
    }
    if (!bestMatch) break;
    if (bestMatch.index > position) pushText(out, text.slice(position, bestMatch.index), `${key}-t${count}`);
    out.push(RULES[best].render(bestMatch, `${key}-i${count}`, words));
    count += 1;
    position = bestMatch.index + bestMatch[0].length;
  }
  if (position < text.length) pushText(out, text.slice(position), `${key}-t${count}`);
  return out;
}

const HEADINGS = ['h3', 'h4', 'h5', 'h6'] as const;

function renderBlocks(blocks: Block[], key: string, words: Words, tight = false): ReactNode[] {
  return blocks.map((block, index) => {
    const k = `${key}.${index}`;
    switch (block.type) {
      case 'code':
        return (
          <div key={k} className="md-pre">
            <div className="md-pre__bar">
              <span>{block.lang || words.text}</span>
              <CopyButton value={block.text} label={words.copyCode} />
            </div>
            <pre><code>{highlight(block.text, block.lang).map((token, index) => (token.kind ? <span key={index} className={`tok tok--${token.kind}`}>{token.text}</span> : token.text))}</code></pre>
          </div>
        );
      case 'heading': {
        const Tag = HEADINGS[Math.min(3, block.level - 1)];
        return <Tag key={k} className={`md-h md-h${block.level}`}>{inline(block.text, k, words)}</Tag>;
      }
      case 'hr': return <hr key={k} className="md-hr" />;
      case 'math': return <MathNode key={k} tex={block.tex} display block />;
      case 'quote': return <blockquote key={k} className="md-quote">{renderBlocks(block.blocks, k, words)}</blockquote>;
      case 'list': {
        const items = block.items.map((item, itemIndex) => {
          const ik = `${k}.${itemIndex}`;
          const first = item.blocks[0];
          return (
            <li key={ik} className={item.checked === null ? undefined : 'md-task'}>
              {item.checked !== null && (
                <span className={`md-check${item.checked ? ' is-checked' : ''}`} role="img" aria-label={item.checked ? words.done : words.todo} />
              )}
              {item.blocks.length === 1 && first.type === 'paragraph' ? inline(first.text, ik, words) : renderBlocks(item.blocks, ik, words, true)}
            </li>
          );
        });
        return block.ordered
          ? <ol key={k} className="md-list" start={block.start}>{items}</ol>
          : <ul key={k} className="md-list">{items}</ul>;
      }
      case 'table':
        return (
          <div key={k} className="md-table">
            <table>
              <thead><tr>{block.head.map((cell, c) => <th key={c} style={{ textAlign: block.align[c] }}>{inline(cell, `${k}.h${c}`, words)}</th>)}</tr></thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>{block.head.map((_, c) => <td key={c} style={{ textAlign: block.align[c] }}>{inline(row[c] ?? '', `${k}.${r}.${c}`, words)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return <p key={k} className={tight ? 'md-p md-p--tight' : 'md-p'}>{inline(block.text, k, words)}</p>;
    }
  });
}

/** #471: a render counter for tests. `null` in the app. */
let blockProbe: ((text: string) => void) | null = null;
export function probeMarkdownBlocks(probe: ((text: string) => void) | null) { blockProbe = probe; }

/** One piece of a streamed reply (see `splitMarkdownBlocks`): it renders again only when its own text changes. */
const MarkdownBlock = memo(function MarkdownBlock({ text, words, at }: { text: string; words: Words; at: number; refsVersion: number }) {
  blockProbe?.(text);
  return <>{renderBlocks(parseBlocks(text.split('\n')), `md${at}`, words)}</>;
});

/**
 * Memoized on its text: a conversation re-rendered by a live update (a streamed
 * reply, a poll, a keystroke in the composer) skips every message whose text is
 * unchanged, instead of reconciling each one's whole tree again.
 * `stream` (#471): a reply still being written. Its text is cut into blocks, and only the block that changes (the last
 * one) is parsed and rendered again (T3 Code, `markdownStreamBlocks.ts`). The page is the same as without it.
 */
export const Markdown = memo(function Markdown({ text, className, resolveLink, stream = false }: { text: string; className?: string; resolveLink?: LinkResolver; stream?: boolean }) {
  const { t } = useI18n();
  const openFile = useContext(OpenFileContext);
  const repository = useContext(ReferenceRepository);
  // #358: only a text that may name a ticket or a page re-renders when the Board learns titles.
  const refs = useMemo(() => mayHoldReference(text), [text]);
  const refsVersion = useSyncExternalStore(subscribeReferences, () => (refs ? referencesVersion() : 0), () => 0);
  useEffect(() => { if (mayHoldPagePath(text)) ensureCatalogue(); }, [text]);
  const words = useMemo(() => ({ ...t.markdown, repository, ...(resolveLink ? { resolveLink } : {}), ...(openFile ? { openFile } : {}) }), [t.markdown, resolveLink, openFile, repository]);
  const clean = useMemo(() => text.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    '), [text]);
  const blocks = useMemo(() => stream ? splitMarkdownBlocks(clean) : null, [clean, stream]);
  const nodes = useMemo(() => {
    if (blocks) return null;
    return renderBlocks(parseBlocks(clean.split('\n')), 'md', words);
  }, [blocks, clean, words, refsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className={className ? `md ${className}` : 'md'}>
    {blocks ? blocks.map((block, at) => <MarkdownBlock key={at} at={at} text={block} words={words} refsVersion={refsVersion} />) : nodes}
  </div>;
});
