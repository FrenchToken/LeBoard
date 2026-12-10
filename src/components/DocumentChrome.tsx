import { isObserver } from '../lib/uiTelemetry';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Pin, PinOff } from 'lucide-react';
import type { ArtifactDetail, ArtifactSummary } from '../../shared/artifacts';
import { api, toFailure } from '../api';
import { Link, paths } from '../router';
import { failureText, useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { safeExternal, type Question } from '../lib/artifacts';
import { kindLabel, kindOf, type AidText } from '../lib/nativeDocument';
import { activityOf, questionRoute } from '../lib/answerRoute';
import { AnswerWorkspace } from './ArtifactAnswer';
import { Markdown } from './Markdown';
import { observerLock, unlessObserver } from '../lib/observerLock';

/*
 * What both readers share: your organisation of a document (pin, explicit
 * read), its related links, and one registered question with its answer.
 * The original-layout reader and the board's own reading show the same
 * question with the same draft, attempts and reviews.
 */

export function usePreference(id: string, onChanged: () => void) {
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  const change = useCallback(async (patch: { pinned?: boolean; read?: boolean; position?: string | null }) => {
    setBusy(true);
    try {
      await api.artifactPreferences(id, patch);
      onChanged();
    } catch (error) {
      const failure = toFailure(error);
      notify({ tone: 'danger', title: m => m.artifacts.reader.changeFailed, detail: m => failureText(failure, m) });
    } finally {
      setBusy(false);
    }
  }, [id, onChanged, notify]);
  return { busy, change };
}

/** He read this revision: read after it was registered (an update registered later is unread again, Latest 05/11). */
export const readThisRevision = (artifact: Pick<ArtifactSummary, 'readAt' | 'registeredAt'>) =>
  artifact.readAt !== null && Date.parse(artifact.readAt) >= Date.parse(artifact.registeredAt);

 
export function useMarkReadOnOpen(artifact: Pick<ArtifactSummary, 'id' | 'readAt' | 'registeredAt' | 'revision'>, change: (patch: { read: boolean }) => Promise<void>, latest: Pick<ArtifactSummary, 'revision'> | null, requested: string | null, unseen = false) {
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (unseen || isObserver()) return;
    const key = `${artifact.id}@${artifact.revision}`;
    if (marked.current === key) return;
    // Without ?revision the server shows the latest one. With it, wait for the list to say which one is the latest (Sol, PR 62).
    const isLatest = requested === null ? true : latest ? latest.revision === artifact.revision : null;
    if (isLatest === null) return;
    marked.current = key;
    if (isLatest && !readThisRevision(artifact)) void change({ read: true });
  }, [artifact, change, latest, requested, unseen]);
}

export function PinButton({ artifact, onChanged, compact }: { artifact: ArtifactSummary; onChanged: () => void; compact: boolean }) {
  const { t } = useI18n();
  const L = t.artifacts.library;
  const { busy, change } = usePreference(artifact.id, onChanged);
  const label = artifact.pinned ? L.unpin : L.pin;
  return (
    <button type="button" className={compact ? 'icon-btn icon-btn--sm' : 'btn btn--ghost btn--sm'} aria-pressed={artifact.pinned} disabled={busy}
      aria-label={compact ? `${label}: ${artifact.title}` : undefined} title={L.pinTitle} {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => void change({ pinned: !artifact.pinned }))}>
      {artifact.pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{!compact && label}
    </button>
  );
}

export function ArtifactLinkChip({ link }: { link: ArtifactSummary['links'][number] }) {
  const { t } = useI18n();
  const kind = t.artifacts.linkKinds[link.kind];
  const href = safeExternal(link.url);
  const internal = link.kind === 'artifact' ? paths.library(link.id) : link.kind === 'ticket' ? paths.tickets(link.id) : null;
  if (internal) return <Link to={internal} className="pill alink" title={`${kind}: ${link.label}`}><span className="alink__kind">{kind}</span>{link.label}</Link>;
  if (href) return <a href={href} className="pill alink" target="_blank" rel="noreferrer noopener" title={`${kind}: ${link.label}`}><span className="alink__kind">{kind}</span>{link.label}<ArrowUpRight size={11} aria-hidden="true" /></a>;
  return <span className="pill alink" title={`${kind}: ${link.id}`}><span className="alink__kind">{kind}</span>{link.label}</span>;
}

type HeadingTag = 'h2' | 'h3' | 'h4';

/**
 * One registered question, as a plain card in the text: a kind line, its
 * title, its prompt, then your answer and what comes back. `anchor` places it
 * in a native document; `level` keeps the page's heading outline in order.
 * `aids` are its opened aids read from the document, shown here once;
 * `ladder` says where they stand. The card says where you are in words, never with a state label.
 */
export function QuestionCard({ detail, question, reload, anchor, level = 'h3', aids, ladder }: {
  detail: ArtifactDetail; question: Question; reload: () => void; anchor?: string; level?: HeadingTag;
  aids?: AidText[]; ladder?: ReactNode;
}) {
  const { t } = useI18n();
  const Q = t.artifacts.questions;
  const C = t.artifacts.card;
  const Heading = level;
  const titleId = `aq-${question.id}`;
  // A one-line context is the document's own label for the question (« Vérification du cours… », « Exercice : … »): it becomes the kind line.
  const label = kindLabel(question.context);
  const kind = label ? kindOf(label) : null;
  const activity = activityOf(questionRoute(question));
  return (
    <article id={anchor} tabIndex={anchor ? -1 : undefined} className={`aquestion aquestion--${question.purpose}${kind ? ` aquestion--${kind}` : ''}`} aria-labelledby={titleId} data-question={question.id}>
      <div className="aquestion__kind" title={Q.purposeHint[question.purpose]}>
        {/* The page's declared activity first (« Travail » or « Étude »); nothing when undeclared. The recipient is named once, by the button. */}
        {activity && <span className={`aquestion__activity aquestion__activity--${activity}`} title={C.activityTitle[activity]}>{C.activity[activity]}</span>}
        {activity && <span aria-hidden="true">·</span>}
        {/* Without a label, the fallback below already says « Décision ». */}
        {question.purpose === 'decision' && label && <span>{C.kind.decision} · </span>}
        {label ? <Markdown text={label} className="aquestion__label" /> : <span>{C.kind[question.purpose]} · {Q.intent[question.intent]}</span>}
      </div>
      <Heading id={titleId} className="aquestion__title">{question.title}</Heading>
      <Markdown text={question.prompt} className="aquestion__prompt" />
      {question.context && !label && (
        <details className="aquestion__context"><summary>{Q.context}</summary><Markdown text={question.context} /></details>
      )}
      <AnswerWorkspace detail={detail} question={question} reload={reload} aids={aids} ladder={ladder} />
    </article>
  );
}

