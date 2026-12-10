import { Markdown } from './Markdown';

/*
 * #504: a text of a night block (question, option, key, explanation) read as Markdown with TeX, as the cards do.
 * Same `Markdown` component: no raw HTML, `$…$` and `$$…$$` through KaTeX. `md--night` keeps the font, colour and
 * line height of the line it sits in and adds no block margin, so a plain text looks as it did.
 * `plain` (an option inside a button): links are reduced to their label, so a click is always the button's.
 */
const stripLinks = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

export function NightText({ text, plain = false }: { text: string; plain?: boolean }) {
  return <Markdown text={plain ? stripLinks(text) : text} className={plain ? 'md--night md--night-inline' : 'md--night'} />;
}
