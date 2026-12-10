import { Fragment, type ReactNode } from 'react';

const INLINE_CODE = /`([^`\n]+)`/g;
const ARROW = /\s*->\s*/g;

function formatPlainSegment(text: string): string {
  return text.replace(ARROW, ' → ');
}

/**
 * Formats inline backtick spans (`code`) into crisp styled <code> pills and converts ASCII arrows (`->`)
 * into typographic arrows (`→`). Pure React nodes — never injects raw HTML.
 */
export function InlineFormattedText({ text, className }: { text: string; className?: string }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;

  for (const match of text.matchAll(INLINE_CODE)) {
    const at = match.index ?? 0;
    if (at > last) {
      nodes.push(<Fragment key={key++}>{formatPlainSegment(text.slice(last, at))}</Fragment>);
    }
    const code = match[1].trim();
    if (code) {
      nodes.push(<code key={key++} className="inbox-inline-code">{code}</code>);
    }
    last = at + match[0].length;
  }

  if (last < text.length) {
    nodes.push(<Fragment key={key++}>{formatPlainSegment(text.slice(last))}</Fragment>);
  }

  return className ? <span className={className}>{nodes}</span> : <>{nodes}</>;
}
