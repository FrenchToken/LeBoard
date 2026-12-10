import type { NativeDocument } from '../shared/native-documents';

/*
 * W6 Inbox & Publish Quality Gate:
 * Deterministic, zero-LLM checks so dense blueprints/explainers never silently ship
 * as 82 KB walls of unexplained jargon with 0 visuals, 0 examples, and 0 clickable citations.
 */

export type QualityWarningCode =
  | 'QUALITY_NO_VISUALS'
  | 'QUALITY_NO_CITATIONS'
  | 'QUALITY_NO_EXAMPLES'
  | 'QUALITY_UNEXPLAINED_JARGON'
  | 'QUALITY_CARD_BARE_WRAPPER'
  | 'QUALITY_LINKED_PAGE_NO_VISUALS'
  | 'QUALITY_LINKED_PAGE_NO_CITATIONS';

export interface QualityWarning {
  code: QualityWarningCode;
  message: string;
}

export interface ExtractedCitation {
  href: string;
  label: string;
}

export interface PageQualityAudit {
  textChars: number;
  wordCount: number;
  visualCount: number;
  citationCount: number;
  hasExamples: boolean;
  jargonAcronyms: string[];
  citations: ExtractedCitation[];
  warnings: QualityWarning[];
}

const COMMON_ACRONYMS = new Set([
  'API', 'APP', 'CLI', 'CPU', 'CSS', 'CSV', 'DB', 'DOM', 'EN', 'EOF', 'FR', 'GB', 'GET', 'GIT',
  'GPU', 'HTML', 'HTTP', 'HTTPS', 'ID', 'IDS', 'IO', 'JSON', 'KB', 'MB', 'MCP', 'MD', 'MIT',
  'MS', 'OK', 'OS', 'PDF', 'PNG', 'POST', 'PR', 'PRS', 'PUT', 'QA', 'RAM', 'REST', 'RPC', 'SDK',
  'SQL', 'SSH', 'SSL', 'SVG', 'TCP', 'TLS', 'TS', 'UI', 'URL', 'URLS', 'USB', 'UTC', 'UTF',
  'UUID', 'UX', 'VS', 'XML', 'YAML',
]);

const EXAMPLE_CUE_RE = /\b(?:example|examples|exemple|exemples|par\s+exemple|for\s+example|e\.g\.|concret|concrete|walkthrough|before\s*\/\s*after|avant\s*\/\s*apr[eè]s|cas\s+concret|case\s+study)\b/i;

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function extractJargonAcronyms(text: string): string[] {
  const found = new Set<string>();
  const matches = text.match(/\b(?:[A-Z]{2,}[0-9A-Za-z/-]*|[A-Z][0-9]+[A-Z0-9/-]*|[A-Za-z]+[A-Z]{2,}[A-Za-z0-9/-]*)\b/g) ?? [];
  for (const raw of matches) {
    const token = raw.replace(/[/-]+$/, '');
    if (token.length < 3 || token.length > 20) continue;
    if (/^\d+$/.test(token)) continue;
    if (COMMON_ACRONYMS.has(token)) continue;
    found.add(token);
    if (found.size >= 16) break;
  }
  return [...found];
}

function extractHtmlCitations(html: string): ExtractedCitation[] {
  const out: ExtractedCitation[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    const href = (match[1] ?? match[2] ?? '').trim();
    if (!href || href === '#' || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    if (!/^(?:https?:\/\/|\/(?:artifacts|bibliotheque|tickets|projects|work|learn)\/)/i.test(href)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const label = decodeBasicEntities(match[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 120) || href;
    out.push({ href, label });
    if (out.length >= 24) break;
  }
  return out;
}

function buildWarnings(stats: {
  textChars: number;
  visualCount: number;
  citationCount: number;
  hasExamples: boolean;
  jargonAcronyms: string[];
  purpose?: string | null;
}): QualityWarning[] {
  const warnings: QualityWarning[] = [];
  const isDense = stats.textChars >= 4500;
  const isSubstantive = stats.textChars >= 3500;

  if (isDense && stats.visualCount === 0) {
    warnings.push({
      code: 'QUALITY_NO_VISUALS',
      message: `Dense page (${stats.textChars} chars of text) has 0 visuals (SVG, image, video, chart, or interactive figure). Add at least one clear visual or diagram so Owner can scan unfamiliar concepts quickly.`,
    });
  }
  if (isSubstantive && stats.citationCount === 0) {
    warnings.push({
      code: 'QUALITY_NO_CITATIONS',
      message: `Substantive page (${stats.textChars} chars) has 0 clickable citation links (<a href="https://..."> or Board links). Add visible, clickable references for external claims and sources.`,
    });
  }
  if (isDense && !stats.hasExamples) {
    warnings.push({
      code: 'QUALITY_NO_EXAMPLES',
      message: `Dense page (${stats.textChars} chars) has no concrete example or walkthrough cue. Include a concrete example before asking Owner to understand or approve unfamiliar concepts.`,
    });
  }
  if (isDense && stats.jargonAcronyms.length >= 5 && stats.visualCount === 0 && !stats.hasExamples) {
    warnings.push({
      code: 'QUALITY_UNEXPLAINED_JARGON',
      message: `Dense jargon (${stats.jargonAcronyms.slice(0, 6).join(', ')}) with 0 visuals and no concrete example. Define unfamiliar acronyms with a concrete example or visual.`,
    });
  }
  return warnings;
}

/** Deterministically audits a published HTML page for visuals, clickable citations, and concrete examples. */
export function auditHtmlPage(html: string, options: { purpose?: string | null } = {}): PageQualityAudit {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const withoutScripts = withoutComments
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');

  const svgCount = (withoutScripts.match(/<svg\b/gi) ?? []).length;
  const imgCount = (withoutScripts.match(/<img\b[^>]*\bsrc\s*=/gi) ?? []).length;
  const videoCount = (withoutScripts.match(/<video\b/gi) ?? []).length;
  const canvasCount = (withoutScripts.match(/<canvas\b/gi) ?? []).length;
  const iframeCount = (withoutScripts.match(/<iframe\b/gi) ?? []).length;
  const visualCount = svgCount + imgCount + videoCount + canvasCount + iframeCount;

  const citations = extractHtmlCitations(withoutScripts);
  const hasCodeOrExampleTag = /<(?:pre|blockquote)\b/i.test(withoutScripts);

  const plainText = decodeBasicEntities(withoutScripts.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  const textChars = plainText.length;
  const wordCount = plainText ? plainText.split(/\s+/).length : 0;
  const hasExamples = hasCodeOrExampleTag || EXAMPLE_CUE_RE.test(plainText);
  const jargonAcronyms = extractJargonAcronyms(plainText);

  const warnings = buildWarnings({
    textChars,
    visualCount,
    citationCount: citations.length,
    hasExamples,
    jargonAcronyms,
    purpose: options.purpose,
  });

  return {
    textChars,
    wordCount,
    visualCount,
    citationCount: citations.length,
    hasExamples,
    jargonAcronyms,
    citations: citations.slice(0, 8),
    warnings,
  };
}

function extractMarkdownCitations(markdown: string): ExtractedCitation[] {
  const out: ExtractedCitation[] = [];
  const seen = new Set<string>();
  const linkRe = /\[([^\]]{1,120})\]\(((?:https?:\/\/|\/(?:artifacts|bibliotheque|tickets|projects|work|learn)\/)[^)\s]+)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(markdown)) !== null) {
    const label = match[1].trim();
    const href = match[2].trim();
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ href, label });
    if (out.length >= 24) break;
  }
  return out;
}

/** Deterministically audits a native Board document (`board_document`) for visuals, clickable citations, and examples. */
export function auditNativeDocument(doc: NativeDocument): PageQualityAudit {
  let visualCount = 0;
  let hasExamples = false;
  const textParts: string[] = [];
  const citations: ExtractedCitation[] = [];
  const seenHref = new Set<string>();

  const pushCite = (href: string, label: string) => {
    if (!href || seenHref.has(href)) return;
    seenHref.add(href);
    citations.push({ href, label });
  };

  if (doc.lead) textParts.push(doc.lead);
  for (const block of doc.blocks) {
    if (block.type === 'interactive' || block.type === 'image' || block.type === 'video' || block.type === 'model3d') {
      visualCount += 1;
      if ('caption' in block && typeof block.caption === 'string') textParts.push(block.caption);
    } else if (block.type === 'text' || block.type === 'aside') {
      textParts.push(block.markdown);
      if (/!\[[^\]]*\]\([^)]+\)|<svg\b|<img\b|<video\b/i.test(block.markdown)) visualCount += 1;
      if (/```|^>\s+/m.test(block.markdown)) hasExamples = true;
      for (const c of extractMarkdownCitations(block.markdown)) pushCite(c.href, c.label);
    } else if (block.type === 'heading') {
      textParts.push(block.text);
    }
  }

  const plainText = textParts.join('\n').replace(/\s+/g, ' ').trim();
  const textChars = plainText.length;
  const wordCount = plainText ? plainText.split(/\s+/).length : 0;
  if (!hasExamples && EXAMPLE_CUE_RE.test(plainText)) hasExamples = true;
  const jargonAcronyms = extractJargonAcronyms(plainText);

  const warnings = buildWarnings({
    textChars,
    visualCount,
    citationCount: citations.length,
    hasExamples,
    jargonAcronyms,
  });

  return {
    textChars,
    wordCount,
    visualCount,
    citationCount: citations.length,
    hasExamples,
    jargonAcronyms,
    citations: citations.slice(0, 8),
    warnings,
  };
}

/** Extracts text and visual presence from an Inbox card document (`board_ask_human` / `board_ask_ticket`). */
function inspectCardDocument(doc: unknown): { textChars: number; hasVisual: boolean; hasExample: boolean } {
  if (!doc || typeof doc !== 'object') return { textChars: 0, hasVisual: false, hasExample: false };
  const parts: string[] = [];
  let hasVisual = false;
  let hasExample = false;

  const visit = (node: unknown, depth = 0): void => {
    if (depth > 8 || node == null) return;
    if (typeof node === 'string') {
      parts.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      const kind = typeof rec.kind === 'string' ? rec.kind : typeof rec.type === 'string' ? rec.type : '';
      if (['figure', 'image', 'picture', 'video', 'chart', 'svg', 'screenshot'].includes(kind)) hasVisual = true;
      if (kind === 'code' || kind === 'example' || kind === 'quote') hasExample = true;
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'id' || k === 'requestId' || k === 'kind' || k === 'type') continue;
        visit(v, depth + 1);
      }
    }
  };

  visit(doc);
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!hasExample && EXAMPLE_CUE_RE.test(text)) hasExample = true;
  return { textChars: text.length, hasVisual, hasExample };
}

/**
 * Audits an Inbox card together with its linked Board pages/documents.
 * Catches bare "Go / Pas encore" wrappers around dense pages that lack visuals or citations.
 */
export function auditInboxCard(
  cardDocument: unknown,
  linkedPages: readonly { ref: string; audit: PageQualityAudit }[],
): QualityWarning[] {
  const warnings: QualityWarning[] = [];
  const card = inspectCardDocument(cardDocument);

  for (const linked of linkedPages) {
    const a = linked.audit;
    if (a.textChars >= 4500 && a.visualCount === 0) {
      warnings.push({
        code: 'QUALITY_LINKED_PAGE_NO_VISUALS',
        message: `Linked page ${linked.ref} is a dense text page (${a.textChars} chars) with 0 visuals. Add a diagram, chart, or visual figure so Owner does not face a wall of text.`,
      });
    }
    if (a.textChars >= 3500 && a.citationCount === 0) {
      warnings.push({
        code: 'QUALITY_LINKED_PAGE_NO_CITATIONS',
        message: `Linked page ${linked.ref} (${a.textChars} chars) has 0 clickable citation links. Add visible clickable <a href="..."> references.`,
      });
    }
    if (a.textChars >= 4500 && !card.hasVisual && !card.hasExample && card.textChars < 320) {
      warnings.push({
        code: 'QUALITY_CARD_BARE_WRAPPER',
        message: `Card asks Owner to decide on a dense page (${linked.ref}, ${a.textChars} chars) with a bare ${card.textChars}-char wrapper and no concrete example or visual summary. Summarize the trade-off with a concrete example right in the card.`,
      });
    }
  }
  return warnings;
}

/** Extracts `/artifacts/<id>` and `/bibliotheque/<id>` references from a card document or URL string. */
export function extractLinkedPageRefs(value: unknown): Array<{ store: 'page' | 'artifact'; id: string; ref: string }> {
  const out: Array<{ store: 'page' | 'artifact'; id: string; ref: string }> = [];
  const seen = new Set<string>();
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const re = /(?:https?:\/\/127\.0\.0\.1:\d+)?\/(artifacts|pages|bibliotheque)\/([A-Za-z0-9_.:%-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const kind = match[1] === 'bibliotheque' ? 'artifact' : 'page';
    let decoded = match[2];
    try { decoded = decodeURIComponent(match[2]); } catch { /* Keep raw token if percent-encoding is malformed. */ }
    const id = decoded.replace(/[/?#].*$/, '');
    const key = `${kind}:${id}`;
    if (!id || seen.has(key)) continue;
    seen.add(key);
    out.push({ store: kind, id, ref: `/${match[1] === 'bibliotheque' ? 'bibliotheque' : 'artifacts'}/${id}` });
  }
  return out;
}
