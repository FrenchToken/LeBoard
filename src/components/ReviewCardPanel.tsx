import { useEffect, useState, type KeyboardEvent } from 'react';
import type { ReviewSourceRef, ReviewSpec } from '../../shared/attention';
import { formatReviewEdits } from '../../shared/review-card';
import type { SourcePeekRequest } from '../../shared/source-peek';
import { useI18n } from '../i18n';
import { SourceCiteChip, SourcePeekDrawer } from './SourcePeekDrawer';

/** Lot 2: the full source behind a review card's excerpt, at the exact cited place. */
export function peekRequestOf(ref: ReviewSourceRef): SourcePeekRequest {
  if (ref.kind === 'conversation') return { kind: 'conversation', sessionId: ref.sessionId, messageId: ref.messageId };
  if (ref.kind === 'file') {
    return { kind: 'file', path: ref.path, ...(ref.startLine ? { line: ref.startLine } : {}), ...(ref.endLine ? { endLine: ref.endLine } : {}) };
  }
  return { kind: 'artifact', id: ref.id, ...(ref.sectionId ? { sectionId: ref.sectionId } : {}) };
}

function sourceRefRaw(ref: ReviewSourceRef): string {
  if (ref.kind === 'conversation') return `session ${ref.sessionId} · msg ${ref.messageId}`;
  if (ref.kind === 'file') {
    const tail = ref.path.split('/').slice(-2).join('/');
    return ref.startLine ? `${tail}:${ref.startLine}${ref.endLine && ref.endLine !== ref.startLine ? `-${ref.endLine}` : ''}` : tail;
  }
  return `artifact ${ref.id}${ref.version ? ` v${ref.version}` : ''}`;
}

function sourceRefHuman(ref: ReviewSourceRef, turnCount: number, fr: boolean): string {
  if (ref.kind === 'conversation') {
    if (turnCount > 0) return fr ? `${turnCount} messages d’origine` : `${turnCount} original messages`;
    return fr ? 'Échange d’origine' : 'Original conversation';
  }
  if (ref.kind === 'file') {
    if (ref.startLine && ref.endLine && ref.endLine !== ref.startLine) {
      return fr ? `Lignes ${ref.startLine} à ${ref.endLine}` : `Lines ${ref.startLine}–${ref.endLine}`;
    }
    return fr ? 'Extrait du fichier' : 'File excerpt';
  }
  return fr ? 'Extrait du document' : 'Document excerpt';
}

/** Compact 3-step visual trail + collapsible real source drawer for `kind: 'review'` cards. */
export function ReviewContextBanner({ review }: { review: ReviewSpec }) {
  const { t } = useI18n();
  const fr = t.locale === 'fr';
  const turns = review.sourceTurns ?? [];
  const [peek, setPeek] = useState<SourcePeekRequest | null>(null);
  const peekRequest = review.sourceRef ? peekRequestOf(review.sourceRef) : null;
  const openPeek = () => { if (peekRequest) setPeek(peekRequest); };
  return (
    <section className="rev-ctx" aria-label={fr ? 'Contexte et source' : 'Context and source'}>
      <ol className="rev-trail">
        {review.trail.map((step, i) => (
          <li key={i} className={`rev-trail__step${step.current ? ' is-current' : ''}`}>
            <span className="rev-trail__num" aria-hidden="true">{i + 1}</span>
            <span className="rev-trail__body">
              <strong className="rev-trail__label">{step.label}</strong>
              {step.detail && <span className="rev-trail__detail">{step.detail}</span>}
            </span>
          </li>
        ))}
      </ol>

      <details className="rev-source">
        <summary className="rev-source__summary">
          <span>{review.sourceTitle || (fr ? 'Voir l’échange source' : 'Show source excerpt')}</span>
          {review.sourceRef && peekRequest && <SourceCiteChip className="rev-source__ref" request={peekRequest} onOpen={setPeek}
            label={sourceRefHuman(review.sourceRef, turns.length, fr)} />}
        </summary>
        <div className="rev-source__body">
          {turns.length > 0 ? (
            <ol className="rev-turns">
              {turns.map((turn, i) => (
                <li key={i} className={`rev-turn${turn.highlight ? ` is-${turn.highlight}` : ''}${peekRequest ? ' is-peekable' : ''}`}
                  {...(peekRequest ? {
                    role: 'button', tabIndex: 0, title: fr ? 'Ouvrir la source complète à cet endroit' : 'Open the full source here',
                    onClick: openPeek,
                    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPeek(); } },
                  } : {})}>
                  <div className="rev-turn__meta">
                    <strong className="rev-turn__who">{turn.speaker}</strong>
                    {turn.at && <span className="rev-turn__at">{turn.at}</span>}
                  </div>
                  <p className="rev-turn__text">{turn.text}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rev-source__empty">
              {fr ? 'Référence vérifiée : ' : 'Verified reference: '}
              {review.sourceRef && <code title={sourceRefRaw(review.sourceRef)}>{sourceRefHuman(review.sourceRef, turns.length, fr)}</code>}
              {peekRequest && <> <SourceCiteChip request={peekRequest} onOpen={setPeek} label={fr ? 'Voir source' : 'View source'} /></>}
            </p>
          )}
        </div>
      </details>
      {peek && <SourcePeekDrawer request={peek} onClose={() => setPeek(null)} />}
    </section>
  );
}

/** Direct inline editable fields opened when the reader picks `review.editOptionId`. */
export function ReviewInlineEditor({
  review,
  locked,
  onChangeText,
}: {
  review: ReviewSpec;
  locked: boolean;
  onChangeText: (formatted: string) => void;
}) {
  const { t } = useI18n();
  const fr = t.locale === 'fr';
  const fields = review.fields ?? [];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map(f => [f.id, f.value])),
  );

  useEffect(() => {
    if (!fields.length) return;
    onChangeText(formatReviewEdits(fields, values));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  if (!fields.length) return null;

  return (
    <section className="rev-editor" aria-label={fr ? 'Corriger les champs' : 'Edit fields'}>
      <header className="rev-editor__head">
        <strong>{fr ? 'Corriger avant enregistrement' : 'Edit before saving'}</strong>
        {review.targetLabel && <span className="rev-editor__target mono">{review.targetLabel}</span>}
      </header>
      <div className="rev-editor__fields">
        {fields.map(field => (
          <div key={field.id} className="rev-field">
            <label className="rev-field__label" htmlFor={`rev-f-${field.id}`}>{field.label}</label>
            <textarea
              id={`rev-f-${field.id}`}
              className="textarea rev-field__input"
              rows={2}
              readOnly={locked}
              value={values[field.id] ?? field.value}
              placeholder={field.hint}
              onChange={event => setValues(prev => ({ ...prev, [field.id]: event.target.value }))}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
