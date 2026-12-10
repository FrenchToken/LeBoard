import { Check, Eye, Minus, Plus } from 'lucide-react';
import type { OptionMetric, QuestionOption } from '../../shared/attention';
import { InlineFormattedText } from './InlineFormattedText';

export interface MatrixOption {
  id: string;
  label: string;
  effect?: string;
  consequence?: string;
  cost?: string;
  metrics?: OptionMetric[];
  pros?: string[];
  cons?: string[];
}

export interface InboxVisualMatrixProps {
  options: readonly MatrixOption[];
  selectedId: string | null;
  hoveredId: string | null;
  comesFrom?: string | null;
  standsNow?: string | null;
  onSelect?: (optionId: string) => void;
  onHover?: (optionId: string | null) => void;
  disabled?: boolean;
  words: boolean;
  /** Compact mode renders only the metrics/trade-offs strip beneath a custom live visual stage. */
  compact?: boolean;
}

/**
 * Auto-synthesized Visual Decision Matrix for the Inbox right pane.
 * Ensures no decision card ever shows a dead, empty, or wall-of-text right pane — even when an agent
 * sent zero custom HTML. Highlights hovered/selected options with zero layout shift (board-ui-design #2, #3, #4).
 */
export function InboxVisualMatrix({
  options,
  selectedId,
  hoveredId,
  comesFrom,
  standsNow,
  onSelect,
  onHover,
  disabled = false,
  words,
  compact = false,
}: InboxVisualMatrixProps) {
  const activeId = hoveredId ?? selectedId;
  const hasContext = !compact && Boolean(comesFrom?.trim() || standsNow?.trim());
  const hasRichOptionMeta = options.some(o => Boolean(o.metrics?.length || o.pros?.length || o.cons?.length));

  if (compact && !hasRichOptionMeta) return null;

  return (
    <div className={`ivm${compact ? ' ivm--compact' : ''}`} data-testid="inbox-visual-matrix">
      {hasContext && (
        <section className="ivm__context" aria-label={words ? 'Contexte' : 'Context summary'}>
          {comesFrom?.trim() && (
            <div className="ivm__ctx-card ivm__ctx-card--why">
              <span className="ivm__kicker">{words ? 'Pourquoi maintenant' : 'Why now'}</span>
              <p className="ivm__ctx-text"><InlineFormattedText text={comesFrom.trim()} /></p>
            </div>
          )}
          {standsNow?.trim() && (
            <div className="ivm__ctx-card ivm__ctx-card--now">
              <span className="ivm__kicker">{words ? 'État actuel' : 'Current state'}</span>
              <p className="ivm__ctx-text"><InlineFormattedText text={standsNow.trim()} /></p>
            </div>
          )}
        </section>
      )}

      {options.length > 0 && (
        <section className="ivm__section" aria-label={words ? 'Comparaison des options' : 'Option comparison'}>
          <header className="ivm__section-head">
            <span className="ivm__kicker">
              {compact
                ? (words ? 'Métriques et compromis' : 'Metrics & trade-offs')
                : (words ? 'Options en un coup d’œil' : 'Options at a glance')}
            </span>
            <span className="ivm__hint">
              {selectedId
                ? (words ? 'Option sélectionnée surlignée' : 'Selected option highlighted')
                : (words ? 'Survolez ou cliquez une option pour comparer' : 'Hover or click an option to compare')}
            </span>
          </header>

          <div className="ivm__grid" data-count={Math.min(options.length, 4)}>
            {options.map((option, index) => {
              const isSelected = selectedId === option.id;
              const isPreviewed = !isSelected && activeId === option.id;
              const impact = option.effect || option.consequence;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`ivm__card${isSelected ? ' is-selected' : ''}${isPreviewed ? ' is-previewed' : ''}`}
                  data-option-id={option.id}
                  aria-pressed={isSelected}
                  aria-disabled={disabled || undefined}
                  onMouseEnter={() => onHover?.(option.id)}
                  onMouseLeave={() => onHover?.(null)}
                  onClick={() => {
                    if (!disabled) onSelect?.(option.id);
                  }}
                >
                  <div className="ivm__card-head">
                    <kbd className="ivm__key" aria-hidden="true">{index + 1}</kbd>
                    <span className="ivm__card-title"><InlineFormattedText text={option.label} /></span>
                    {isSelected && (
                      <span className="ivm__badge ivm__badge--selected">
                        <Check size={12} aria-hidden="true" />
                        {words ? 'Choisi' : 'Selected'}
                      </span>
                    )}
                    {isPreviewed && (
                      <span className="ivm__badge ivm__badge--preview">
                        <Eye size={12} aria-hidden="true" />
                        {words ? 'Aperçu' : 'Viewing'}
                      </span>
                    )}
                  </div>

                  {impact && (
                    <p className="ivm__impact">
                      <InlineFormattedText text={impact} />
                    </p>
                  )}

                  {option.cost && (
                    <p className="ivm__cost">
                      <span>{words ? 'Coût :' : 'Cost:'}</span> <InlineFormattedText text={option.cost} />
                    </p>
                  )}

                  {option.metrics && option.metrics.length > 0 && (
                    <div className="ivm__metrics">
                      {option.metrics.map((m, mi) => (
                        <div key={`${m.label}-${mi}`} className={`ivm__metric ivm__metric--${m.tone ?? 'neutral'}`}>
                          <span className="ivm__metric-label">{m.label}</span>
                          <span className="ivm__metric-value">
                            {m.value}
                            {m.delta && <span className="ivm__metric-delta">{m.delta}</span>}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {(option.pros?.length || option.cons?.length) ? (
                    <div className="ivm__tradeoffs">
                      {option.pros?.map((pro, pi) => (
                        <div key={`p-${pi}`} className="ivm__pill ivm__pill--pro">
                          <Plus size={12} aria-hidden="true" />
                          <span><InlineFormattedText text={pro} /></span>
                        </div>
                      ))}
                      {option.cons?.map((con, ci) => (
                        <div key={`c-${ci}`} className="ivm__pill ivm__pill--con">
                          <Minus size={12} aria-hidden="true" />
                          <span><InlineFormattedText text={con} /></span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Interactive stage switcher bar rendered right above a custom HTML/SVG live preview stage
 * so Owner can see which option is previewed and switch states directly with zero layout shift.
 */
export function VisualStageBar({
  options,
  selectedId,
  hoveredId,
  hasBaseline,
  caption,
  onSelect,
  onHover,
  disabled,
  words,
}: {
  options: readonly Pick<QuestionOption, 'id' | 'label'>[];
  selectedId: string | null;
  hoveredId: string | null;
  hasBaseline: boolean;
  caption?: string | null;
  onSelect?: (optionId: string | null) => void;
  onHover?: (optionId: string | null) => void;
  disabled?: boolean;
  words: boolean;
}) {
  const activeId = hoveredId ?? selectedId;
  return (
    <div className="ivm-stage-bar">
      {caption && <span className="ivm-stage-bar__caption">{caption}</span>}
      {options.length > 0 && (
        <div className="ivm-stage-bar__pills" role="group" aria-label={words ? 'État affiché' : 'Preview state'}>
          {hasBaseline && (
            <button
              type="button"
              className={`ivm-stage-bar__pill${activeId === null ? ' is-active' : ''}`}
              aria-pressed={activeId === null}
              onMouseEnter={() => onHover?.(null)}
              onClick={() => { if (!disabled) onSelect?.(null); }}
            >
              {words ? 'Aujourd’hui' : 'Today'}
            </button>
          )}
          {options.map((opt, idx) => {
            const isActive = activeId === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className={`ivm-stage-bar__pill${isActive ? ' is-active' : ''}`}
                aria-pressed={isActive}
                onMouseEnter={() => onHover?.(opt.id)}
                onMouseLeave={() => onHover?.(null)}
                onClick={() => { if (!disabled) onSelect?.(opt.id); }}
              >
                <span className="ivm-stage-bar__num">{idx + 1}</span>
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
