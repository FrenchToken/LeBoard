import { useId } from 'react';
import { useI18n } from '../i18n';

type Recommended = { id: string; label: string; recommended?: { reason: string } };
/**
 * #463 (Owner, 20/11): the agent's view and its recommendation are hidden first on every card; one button shows them.
 * The text opens below the button, never inside an option, so the answer buttons above keep their boxes and the button does not move.
 * A card with no recommendation shows no button.
 */
export function RecommendationReveal({ options, open, onToggle }: { options: Recommended[]; open: boolean; onToggle: () => void }) {
  const { t } = useI18n(), c = t.attention.card, id = useId();
  const withReason = options.filter(option => option.recommended);
  if (withReason.length === 0) return null;
  return <>
    <button type="button" className="qopts__reveal" aria-expanded={open} aria-controls={id} onClick={onToggle}>{open ? c.hideRecommendation : c.showRecommendation}</button>
    {open && <ul id={id} className="qopts__recs">{withReason.map(option => <li key={option.id}><strong>{option.label}</strong><span className="qopts__rec">{c.recommended(option.recommended!.reason)}</span></li>)}</ul>}
  </>;
}
