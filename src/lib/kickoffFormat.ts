import type { KickoffProposal } from '../../shared/kickoff';

/**
 * Cleans raw Markdown / table / truncated token noise from harvested agent discoveries
 * so titles and snippets read like calm, human-authored ticket suggestions.
 */
export function cleanKickoffMarkdown(raw: string): string {
  let text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // Leading Markdown table cells like "| 12 | **Fail** | Rest of text" -> "Fail — Rest of text"
  const tableMatch = text.match(/^\|\s*(?:\d+\s*\|\s*)?\*{0,2}([^|*]+?)\*{0,2}\s*\|\s*(.*)$/);
  if (tableMatch) {
    const badge = tableMatch[1].trim();
    const rest = tableMatch[2].trim();
    text = badge && rest ? `${badge} — ${rest}` : rest || badge;
  }

  // Convert Markdown links [Label](url) -> Label
  text = text.replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1');
  // Strip broken trailing Markdown link fragments like "[Evidenc…" or "[Settleme…"
  text = text.replace(/\s*\[[^\]\n]{1,40}(?:…|\.\.\.)?$/g, '');
  // Strip trailing "· [..." fragments left after removing broken links
  text = text.replace(/\s*[·•-]\s*$/g, '');

  // Strip Markdown bold/italic markers (both matched and dangling at edges from truncation)
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/^\*{1,2}\s*/, '').replace(/\s*\*{1,2}:?$/, '');

  // Unwrap inline backticks `token` -> token, and clean dangling truncated backtick "`rd…"
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/`[^\s`]{0,24}(?:…|\.\.\.)?$/g, '');
  text = text.replace(/`/g, '');

  // Clean stray dangling punctuation left after truncation like "(foo, bar, " or trailing ":"
  text = text.replace(/,\s*(?:…|\.\.\.)?$/, '…');
  text = text.replace(/\s*:\s*$/, '');
  text = text.replace(/\s+/g, ' ').trim();

  return text;
}

function stripLeadingTarget(text: string, targetRef: string | null): string {
  if (!targetRef) return text;
  const escaped = targetRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = text.replace(new RegExp(`^${escaped}\\s*[:—–-]\\s*`, 'i'), '').trim();
  return stripped || text;
}

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[….,:;!?'"()[\]{}`*_—–|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimAtWord(text: string, maxLen: number): { head: string; tail: string } {
  if (text.length <= maxLen) return { head: text, tail: '' };
  const slice = text.slice(0, maxLen);
  const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (boundary >= Math.floor(maxLen * 0.45)) {
    return {
      head: text.slice(0, boundary + 1).trim(),
      tail: text.slice(boundary + 1).trim(),
    };
  }
  const space = slice.lastIndexOf(' ');
  const cut = space >= Math.floor(maxLen * 0.55) ? space : maxLen;
  return {
    head: `${text.slice(0, cut).replace(/[,;:\s-]+$/, '')}…`,
    tail: text.slice(cut).trim(),
  };
}

export interface FormattedKickoffProposal {
  headline: string;
  detail: string | null;
}

/**
 * Produces a clean, non-duplicated headline + optional detail line for a Kickoff proposal.
 * - Prefers fuller `summary` over a mid-word truncated `title`.
 * - Strips redundant `targetRef:` prefix when `targetRef` is displayed as a pill.
 * - Never repeats the exact same sentence in both `headline` and `detail`.
 */
export function formatKickoffProposal(
  proposal: Pick<KickoffProposal, 'title' | 'summary' | 'evidenceSnippet' | 'targetRef'>,
): FormattedKickoffProposal {
  const cleanTitle = cleanKickoffMarkdown(stripLeadingTarget(proposal.title ?? "", proposal.targetRef));
  const cleanSummary = cleanKickoffMarkdown(stripLeadingTarget(proposal.summary ?? "", proposal.targetRef));
  const cleanSnippet = cleanKickoffMarkdown(stripLeadingTarget(proposal.evidenceSnippet ?? "", proposal.targetRef));

  const normTitle = normalizeForCompare(cleanTitle);
  const normSummary = normalizeForCompare(cleanSummary);
  const normSnippet = normalizeForCompare(cleanSnippet);

  // Pick the richest primary sentence if title is just a truncated prefix of summary/snippet
  let primary = cleanTitle;
  if (cleanSummary && (normSummary.startsWith(normTitle.slice(0, 32)) || !cleanTitle)) {
    primary = cleanSummary.length >= cleanTitle.length ? cleanSummary : cleanTitle;
  } else if (cleanSnippet && normSnippet.startsWith(normTitle.slice(0, 32)) && cleanSnippet.length > cleanTitle.length) {
    primary = cleanSnippet;
  }

  // Split into crisp headline (max ~135 chars) + optional remainder
  const sentenceBreak = primary.match(/^(.{35,140}?[.!?])\s+(.+)$/);
  let headline: string;
  let remainder = '';
  if (sentenceBreak) {
    headline = sentenceBreak[1].trim();
    remainder = sentenceBreak[2].trim();
  } else {
    const split = trimAtWord(primary, 138);
    headline = split.head;
    remainder = split.tail;
  }

  // Only show a detail line if it contributes genuinely new information beyond headline
  const candidateDetail = remainder || cleanSnippet || cleanSummary;
  const normHead = normalizeForCompare(headline);
  const normDetail = normalizeForCompare(candidateDetail);

  let detail: string | null = null;
  if (
    candidateDetail &&
    normDetail.length > 16 &&
    normDetail !== normHead &&
    !normHead.includes(normDetail) &&
    !normDetail.startsWith(normHead.slice(0, Math.min(normHead.length, 48)))
  ) {
    detail = candidateDetail;
  } else if (remainder && normalizeForCompare(remainder).length > 12) {
    detail = remainder;
  }

  return { headline: headline || proposal.title, detail };
}

/** Case-insensitive normalized project scope match between a proposal and Work's selected project. */
export function matchesKickoffScope(
  proposal: Pick<KickoffProposal, 'projectRef'>,
  scopeName: string | null | undefined,
): boolean {
  if (!scopeName) return true;
  if (!proposal.projectRef) return false;
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const ref = normalize(proposal.projectRef);
  const scope = normalize(scopeName);
  return Boolean(ref && scope && (ref === scope || ref.includes(scope) || scope.includes(ref)));
}
