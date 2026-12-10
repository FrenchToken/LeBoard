import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { QuestionDocument } from '../../shared/attention';
import { useI18n } from '../i18n';
import { InlineFormattedText } from './InlineFormattedText';

type OptionView = { id: string; label: string; consequence?: string; cost?: string; recommended?: { reason: string } };

/**
 * #463, narrowed by #492: the Inbox shows options side by side (one column per option, one row per dimension) only for a
 * real comparison: a decision about a system (`subject` system) whose options carry a consequence or a cost. Two to
 * four options. #537: a screen decision (`subject` ui) keeps plain buttons; its page changes on each click. A fact
 * question (`kind: 'fact'`), a decision with another subject, a practice card and a card with a `decision` comparison
 * keep plain buttons or their own form.
 */
export function sideBySide(doc: QuestionDocument | null, options: OptionView[]): boolean {
  return !!doc && doc.purpose === 'decision' && doc.kind !== 'fact' && !doc.decision && doc.subject === 'system'
    && options.length >= 2 && options.length <= 4 && options.some(option => option.consequence?.trim() || option.cost?.trim());
}

/** Width the columns need: the label column (8 rem = 128 px), 180 px per option, and the 8 px gaps. Under it, the options stack. */
export const columnsNeed = (count: number) => 128 + count * 180 + (count + 1) * 8;

/** The width of the element itself (not the window): the card's pane decides, with Context open or closed. */
function useOwnWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current; if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0));
    watch.observe(node); return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * The options as columns, or stacked when the pane is too narrow for readable columns (#492). The header of each column is the option itself (a radio, as in the list): a click selects it
 * and nothing moves, because every column keeps its width. Rows: what changes, cost, and the agent's view when shown.
 */
export function OptionsCompare({ id, options, chosen, locked, showRecommendation, onToggleRecommendation, onPick, onHover }: {
  id: string; options: OptionView[]; chosen: string | null; locked: boolean; showRecommendation: boolean; onToggleRecommendation?: () => void; onPick: (id: string) => void; onHover?: (id: string | null) => void;
}) {
  const { t } = useI18n(), fr = t.locale === 'fr', c = t.attention.card;
  const empty = <span className="qcompare__none" aria-label={fr ? 'Non renseigné' : 'Not given'}>—</span>;
  const rows: { key: string; name: string; cell: (option: OptionView) => ReactNode }[] = [];
  if (options.some(option => option.consequence?.trim())) rows.push({ key: 'changes', name: fr ? 'Ce qui change' : 'What changes', cell: option => option.consequence?.trim() ? <InlineFormattedText text={option.consequence.trim()} /> : empty });
  if (options.some(option => option.cost?.trim())) rows.push({ key: 'cost', name: fr ? 'Coût' : 'Cost', cell: option => option.cost?.trim() ? <InlineFormattedText text={option.cost.trim()} /> : empty });
  if (showRecommendation && options.some(option => option.recommended)) rows.push({ key: 'agent', name: fr ? 'Avis de l’agent' : 'Agent’s view',
    cell: option => option.recommended ? <span className="qopts__rec">{c.recommended(option.recommended.reason)}</span> : empty });
  const [ref, width] = useOwnWidth<HTMLFieldSetElement>();
  const stacked = width < columnsNeed(options.length);
  const radio = (option: OptionView, i: number) => {
    const checked = chosen === option.id;
    return <label className={`qopts__item${checked ? ' is-checked' : ''}`} aria-disabled={locked || undefined}
      onMouseEnter={() => onHover?.(option.id)} onMouseLeave={() => onHover?.(null)}>
      <input type="radio" name={`${id}-choice`} value={option.id} checked={checked} onChange={() => onPick(option.id)} />
      <span className="qopts__main"><span className="qopts__label"><InlineFormattedText text={option.label} /></span></span>
      {i < 9 && <kbd className="kbd" aria-hidden="true">{i + 1}</kbd>}
    </label>;
  };
  return <fieldset ref={ref} className="qopts qcompare" disabled={locked} data-layout={stacked ? 'stacked' : 'columns'} style={{ '--options': options.length } as CSSProperties}>
    <legend className="sr-only">{t.attention.form.choose}</legend>
    {/* #463: hidden first. The button is above the table so the agent's row, which grows below it, never moves it. */}
    {onToggleRecommendation && options.some(option => option.recommended) && <button type="button" className="qopts__reveal qcompare__reveal" aria-expanded={showRecommendation} onClick={onToggleRecommendation}>{showRecommendation ? c.hideRecommendation : c.showRecommendation}</button>}
    {stacked ? <div className="qcompare__stack">{options.map((option, i) => <div key={option.id} className="qcompare__block" data-chosen={chosen === option.id || undefined}>
      {radio(option, i)}
      <dl className="qcompare__facts" hidden={rows.every(row => row.cell(option) === empty) || undefined}>{rows.filter(row => row.cell(option) !== empty).map(row => <div key={row.key} data-row={row.key}><dt>{row.name}</dt><dd>{row.cell(option)}</dd></div>)}</dl>
    </div>)}</div> : <div className="qcompare__scroll">
      <table className="qcompare__table">
        <thead><tr>
          <td className="qcompare__dim" />
          {options.map((option, i) => <th key={option.id} scope="col" data-chosen={chosen === option.id || undefined}>{radio(option, i)}</th>)}
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.key} data-row={row.key}>
          <th scope="row" className="qcompare__dim">{row.name}</th>
          {options.map(option => <td key={option.id} data-chosen={chosen === option.id || undefined}>{row.cell(option)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>}
  </fieldset>;
}
