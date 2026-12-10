import { Select } from './Select';
import { useId, useState, type ReactNode } from 'react';
import { ArchiveRestore, Check, CircleAlert, CircleCheck, Copy, LoaderCircle, RefreshCw, TriangleAlert, X } from 'lucide-react';
import type { ArtifactAttempt, ArtifactDetail, ArtifactResponseRoute, ArtifactReview, LearningAssistance } from '../../shared/artifacts';
import { api, type ApiFailure } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useNow } from '../lib/hooks';
import { agentName } from '../lib/agents';
import { providerName } from '../lib/sessions';
import { resolveNative } from '../lib/native';
import { waitText } from '../lib/nativeChat';
import { requestId as newIdentity } from '../lib/uuid';
import {
  ASSISTANCE, DRAFT_MAX, answerOpKey, artifactFailure, attemptsFor, currentOf, deliverOpKey, reviewErrorText, type FailureContext, dismissOperation, dropKept, editDraft, flushDraft, keepMine, loadTheirs, recordOpKey,
  requestAssessment, requestStudyReview, resolveRecovered, restoreKept, retryAnswer, retryDraft, retryOperation, reviewOpKey, runOperation, saveAgain, sendToAuthor, submitAnswer,
  useArtifactDraft, useOperation,
  type AnswerInput, type DeliverInput, type DraftEntry, type Question, type RecordInput, type ResponseState, type ReviewInput,
} from '../lib/artifacts';
import { answerCopyText, canSendToAuthor, offersTutorHelp, primaryAction, type Creator, type Destination } from '../lib/answerRoute';
import { cardModel, replyMarkdown, type AidText, type AnswerModel, type CardDetail, type CardModel, type CardReply } from '../lib/nativeDocument';
import { CopyButton, copyText } from './Copy';
import { ProviderGlyph } from './Glyphs';
import { openInAssistant } from './MainAgents';
import { companionStore } from '../state/companion';
import { Markdown } from './Markdown';

/*
 * Your answer to one question, and what comes back. The server decides where
 * an answer goes and sends it when it saves it (docs/question-routing.md):
 *
 * - to the document's author (a work page): « Envoyer à <auteur> », then one
 *   line « Réponse à <auteur> · <state> » from the server's receipts, and the
 *   author's reply as feedback, never a verdict. A practice answer can also
 *   count for your learning, on your explicit request only.
 * - to a separate review (a study page): « Envoyer pour relecture », then
 *   « Relu par <relecteur> », named by the review itself, and its verdict.
 * - nowhere (a decision): saved.
 *
 * The client never sends a review after saving an answer. Aids show once;
 * everything else (route, receipts, reviewer, times, basis, record, help)
 * stays in one closed « Détails ».
 */

/**
 * A native conversation recorded by provider and bare native ID, linked to its exact board
 * page (`provider:id`); named when the board has it loaded. The full ID stays in the tooltip.
 */
export function NativeRef({ provider, nativeId }: { provider: 'claude' | 'codex' | 'gemini'; nativeId: string | null }) {
  const { t } = useI18n();
  const { snapshot, index } = useWorkspace();
  if (!nativeId) return <span className="aref"><ProviderGlyph provider={provider} size={12} />{providerName(provider, t)}</span>;
  const { session, boardId } = resolveNative(index.sessions, snapshot?.sessions ?? [], provider, nativeId);
  return (
    <Link to={paths.agents(boardId)} className="aref subtle-link" title={`${providerName(provider, t)} · ${nativeId}`}>
      <ProviderGlyph provider={provider} size={12} />
      {session ? agentName(session) : <span className="mono">{nativeId.slice(0, 8)}…</span>}
      {/* Said only once the board's chats are read and discovered: a document can open before them. */}
      {!session && snapshot && !snapshot.discoveryPending && <span className="aref__note">· {t.artifacts.reader.notOnBoard}</span>}
    </Link>
  );
}

/** A conversation's board page and its name, when the board has it loaded. */
function useConversation(target: Creator) {
  const { snapshot, index } = useWorkspace();
  if (!target) return { name: null, boardId: null };
  const { session, boardId } = resolveNative(index.sessions, snapshot?.sessions ?? [], target.provider, target.nativeId);
  return { name: session ? agentName(session) : null, boardId };
}

/** The author, inline: their conversation's name (else provider and short ID), linked to its exact page. */
function AuthorRef({ target }: { target: Creator }) {
  const { t } = useI18n();
  const { name, boardId } = useConversation(target);
  if (!target || !boardId) return <span>{t.artifacts.card.theAuthor}</span>;
  return (
    <Link to={paths.agents(boardId)} className="aref subtle-link lq-ref" title={`${providerName(target.provider, t)} · ${target.nativeId}`}>
      <ProviderGlyph provider={target.provider} size={13} />
      {name ?? <>{providerName(target.provider, t)} <span className="mono">{target.nativeId.slice(0, 8)}…</span></>}
    </Link>
  );
}

/**
 * The actual reviewer, from the review itself: its provider, opening its own
 * conversation in the side assistant (where the board started it). Never
 * « the Tutor ». The native ID stays in « Détails ».
 *
 * `open`: that conversation quotes the question's private reference (the
 * review request carries it). It opens from here only when the question lets
 * the reference show after an attempt; otherwise the reviewer is named, not linked.
 */
function ReviewerRef({ review, open }: { review: ArtifactReview; open: boolean }) {
  const { t } = useI18n();
  const label = <><ProviderGlyph provider={review.provider} size={13} />{providerName(review.provider, t)}</>;
  if (!open || !review.conversationId) return <span className="aref lq-ref" title={open ? undefined : t.artifacts.card.reviewPrivate}>{label}</span>;
  return (
    <button type="button" className="aref subtle-link lq-ref lq-ref--button" title={t.artifacts.card.openReview}
      onClick={() => companionStore.openChat(review.conversationId)}>
      {label}
    </button>
  );
}

/** A review conversation can be opened from the card: only when the question's reference may show after an attempt. */
const reviewOpens = (question: Question) => question.revealPolicy === 'after-attempt' && !question.pretest;

/** A review's native conversation in « Détails »: linked when it may be opened, else its ID as plain text. */
function ReviewNativeId({ review, open }: { review: ArtifactReview; open: boolean }) {
  const { t } = useI18n();
  if (open || !review.nativeId) return <NativeRef provider={review.provider} nativeId={review.nativeId} />;
  return (
    <span className="aref" title={`${providerName(review.provider, t)} · ${review.nativeId} · ${t.artifacts.card.reviewPrivate}`}>
      <ProviderGlyph provider={review.provider} size={12} />
      <span className="mono">{review.nativeId.slice(0, 8)}…</span>
    </span>
  );
}

/** Why it didn't happen, in words; the server's code only inside a collapsed technical detail. */
function Reason({ failure, context }: { failure: ApiFailure | null; context: FailureContext }) {
  const { t } = useI18n();
  if (!failure) return null;
  const reason = artifactFailure(failure, t, context);
  return <ReasonText text={reason.text} technical={reason.technical} />;
}

function ReasonText({ text, technical }: { text: string; technical: string | null }) {
  const { t } = useI18n();
  return (
    <span className="areason">
      <span>{text}</span>
      {technical && <details className="atech"><summary>{t.artifacts.failures.technical}</summary><code>{technical}</code></details>}
    </span>
  );
}

export function StateLabel({ state }: { state: ResponseState }) {
  const { t } = useI18n();
  return <span className={`astate astate--${state}`}>{t.artifacts.questions.states[state]}</span>;
}

/** Focus the Tutor's composer once the side assistant has drawn it, caret at the end of the draft. */
/** The Tutor's composer, once its conversation (now a page to load) is on screen; given up quietly after about a second. */
function focusTutorSoon(tries = 60) {
  requestAnimationFrame(() => {
    const field = document.querySelector('textarea[data-role-compose="tutor"]');
    if (!(field instanceof HTMLTextAreaElement)) { if (tries > 0) focusTutorSoon(tries - 1); return; }
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
}

/**
 * Opens the Tutor in the side assistant, the way the main agents open there:
 * its own conversation, with an editable first line naming this question
 * (document, question and their IDs). A draft you already typed stays.
 * Nothing is sent. Offered only where the answer does not go to an author:
 * on a work page, a Tutor button beside « Envoyer à <auteur> » would read
 * as a second recipient.
 */
export function AskTutor({ detail, question }: { detail: ArtifactDetail; question: Question }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  return (
    <button type="button" className="lq-link" title={C.askTutorTitle}
      onClick={() => { openInAssistant('tutor', C.askTutorDraft(detail.artifact.title, question.title, `${detail.artifact.id} · ${question.id}`)); focusTutorSoon(); }}>
      {C.askTutor}
    </button>
  );
}

/** « Copier ma réponse »: the answer, under one line naming its document and question, for the author's own conversation. */
function CopyAnswer({ detail, question, attempt }: { detail: ArtifactDetail; question: Question; attempt: ArtifactAttempt }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const value = answerCopyText(C.copyHeader(detail.artifact.title, question.title, `${detail.artifact.id} · ${question.id}`), attempt);
  async function copy() {
    const ok = await copyText(value);
    setState(ok ? 'done' : 'failed');
    window.setTimeout(() => setState('idle'), 1600);
  }
  return (
    <button type="button" className="lq-link" onClick={() => void copy()}>
      {state === 'done' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {state === 'done' ? t.common.copied : state === 'failed' ? t.common.copyFailed : C.copyAnswer}
    </button>
  );
}

/* ───────────── The answer ───────────── */

/**
 * `aids`: this question's opened aids, read from the document (shown here
 * once, and nowhere else on the page). `ladder`: where the aids stand.
 */
export function AnswerWorkspace({ detail, question, reload, aids = [], ladder = null }: {
  detail: ArtifactDetail; question: Question; reload: () => void; aids?: AidText[]; ladder?: ReactNode;
}) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const artifactId = detail.artifact.id;
  const revision = detail.artifact.revision;
  const all = attemptsFor(detail.attempts, question.id);
  // Attempts on this question as it reads now (same fingerprint; else same bundle). A CSS-only bundle keeps them; a changed scenario doesn't.
  const model = cardModel(all, currentOf(question, revision), aids, question);
  const latest = model.latest;
  const answer = model.answer;
  const [writing, setWriting] = useState(false);
  const server = detail.drafts.find(draft => draft.questionId === question.id && draft.revision === revision);
  const unsent = Boolean(server && server.text.trim() && !all.some(attempt => attempt.text === server.text));
  /*
   * The field stays closed after an answer: the saved draft still holds that
   * answer's text, so an open field would show it twice. « Nouvelle tentative »
   * opens it with that text to rework, and is the main action after a
   * partial or failed verdict. A draft that differs from every answer keeps it open.
   */
  const retry = model.reply?.state === 'completed' && (model.reply.verdict === 'partial' || model.reply.verdict === 'fail');
  const editorOpen = writing || !latest || unsent;
  const help = latest !== null || model.aids.length > 0;
  return (
    <div className="aanswer">
      {latest && <AnswerText attempt={latest} />}
      {latest && answer && <AnswerDestination answer={answer} detail={detail} question={question} reload={reload} />}
      {help && <Aids aids={model.aids} />}
      {help && ladder}
      {editorOpen
        ? <AnswerEditor key={`${artifactId}|${revision}|${question.id}`} detail={detail} question={question} route={model.route} reload={reload} again={latest !== null}
          autoFocus={writing} onSent={() => setWriting(false)} onClose={writing && latest && !unsent ? () => setWriting(false) : null} />
        : (
          <div className="lq-actions">
            <button type="button" className={`btn ${retry ? 'btn--primary' : 'btn--secondary'}`} onClick={() => setWriting(true)}>{C.another}</button>
            {offersTutorHelp(model.route) && <AskTutor detail={detail} question={question} />}
          </div>
        )}
      {latest && answer?.learning && <LearningAssessment answer={answer} question={question} artifactId={artifactId} reload={reload} />}
      {latest && model.reply?.state === 'completed' && model.reply.review && (
        <RecordControl review={model.reply.review} attempt={latest} question={question} artifactId={artifactId} reload={reload} />
      )}
      {!help && ladder}
      {model.earlier.length > 0 && <EarlierAnswers model={model} />}
      {latest && <Details model={model} attempt={latest} question={question} />}
    </div>
  );
}

function AnswerText({ attempt }: { attempt: ArtifactAttempt }) {
  const { t, f } = useI18n();
  const now = useNow();
  return (
    <section className="lq-answer" aria-label={t.artifacts.attempts.yourAnswer}>
      <p className="lq-answer__who" title={f.fullDateTime(attempt.createdAt)}>{t.artifacts.card.yourAnswer(f.relativeTime(attempt.createdAt, now))}</p>
      <p className="lq-answer__text">{attempt.text}</p>
    </section>
  );
}

/** The opened aids, each once: their authored text already names them (« Indice 1 · … »). */
function Aids({ aids }: { aids: AidText[] }) {
  if (!aids.length) return null;
  return (
    <div className="lq-aids">
      {aids.map(aid => <div key={aid.blockId} className={`lq-aid${aid.stage ? ` lq-aid--${aid.stage}` : ''}`}><Markdown text={aid.markdown} className="lq-aid__md" /></div>)}
    </div>
  );
}

/* ───────────── Where the answer went ───────────── */

/** The one destination line under the answer, and what came back from there. */
function AnswerDestination({ answer, detail, question, reload }: {
  answer: AnswerModel; detail: ArtifactDetail; question: Question; reload: () => void;
}) {
  const { t } = useI18n();
  const destination = answer.destination;
  if (destination.to === 'author') return <AuthorDestination destination={destination} attempt={answer.attempt} detail={detail} question={question} reload={reload} />;
  if (destination.to === 'review') return <ReviewDestination answer={answer} question={question} artifactId={detail.artifact.id} reload={reload} />;
  return <p className="lq-reply lq-reply--quiet">{t.artifacts.card.decisionSaved}</p>;
}

type AuthorDestinationValue = Extract<Destination, { to: 'author' }>;

/**
 * « Réponse à <auteur> · <state> », then the author's reply as feedback.
 * Not delivered: « Enregistrée, non transmise », why, the author's exact
 * conversation and a copy of the answer. A send that may have happened is
 * never repeated from here.
 */
function AuthorDestination({ destination, attempt, detail, question, reload }: {
  destination: AuthorDestinationValue; attempt: ArtifactAttempt; detail: ArtifactDetail; question: Question; reload: () => void;
}) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const { boardId } = useConversation(destination.target);
  const opKey = deliverOpKey(attempt.id);
  const op = useOperation<DeliverInput>(opKey);
  const state = destination.state;
  const fallback = (
    <span className="lq-route__actions">
      {destination.target && boardId && (
        <Link to={paths.agents(boardId)} className="lq-link" title={`${providerName(destination.target.provider, t)} · ${destination.target.nativeId}`}>
          <ProviderGlyph provider={destination.target.provider} size={13} />{C.openAuthor}
        </Link>
      )}
      <CopyAnswer detail={detail} question={question} attempt={attempt} />
    </span>
  );

  if (state === 'blocked') {
    const code = destination.code;
    const why = code ? C.notSentWhy[code] ?? (t.nativeChat.codes as Record<string, string>)[code] ?? C.notSentOther
      : destination.target ? C.notSentOther : C.notSentWhy.ARTIFACT_AUTHOR_MISSING;
    async function send() {
      if (await sendToAuthor(detail.artifact.id, attempt.id)) reload();
    }
    const busy = op?.phase === 'sending';
    return (
      <div className="lq-route lq-route--held" data-route-state="blocked">
        <p className="lq-route__line"><strong>{C.notSent}</strong> {why}</p>
        <p className="lq-route__line">
          {fallback}
          {canSendToAuthor(destination) && (
            <button type="button" className="lq-link lq-link--strong" disabled={busy} onClick={() => void send()}>
              {busy ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
              {busy ? C.sending : C.sendAgain}
            </button>
          )}
        </p>
        {op?.phase === 'uncertain' && <p className="lq-route__note is-warn" role="alert">{C.sendUncertain}</p>}
        {op?.phase === 'refused' && (
          <p className="lq-route__note is-danger" role="alert"><strong>{C.sendRefused}</strong> <Reason failure={op.failure} context="deliver" />
            <button type="button" className="icon-btn icon-btn--sm" aria-label={t.artifacts.answer.dismiss} onClick={() => dismissOperation(opKey)}><X size={12} aria-hidden="true" /></button>
          </p>
        )}
      </div>
    );
  }

  return (
    <>
      <p className="lq-route" data-route-state={state} title={C.authorStateTitle[state]} role={state === 'sending' ? 'status' : undefined}>
        <span>{C.answerTo} <AuthorRef target={destination.target} /></span>
        <span className={`lq-route__state is-${state}`}>
          {state === 'sending' && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
          {C.authorState[state]}
        </span>
      </p>
      {state === 'queued' && destination.code && <p className="lq-route__note" role="status" data-answer-waits>{waitText(destination.code, t)}</p>}
      {(state === 'uncertain' || state === 'failed') && (
        <div className="lq-route lq-route--held">
          <p className="lq-route__line">{state === 'uncertain' ? C.uncertainText : C.failedText}</p>
          <p className="lq-route__line">{fallback}</p>
        </div>
      )}
      {destination.reply && (
        <div className="lq-reply lq-reply--author">
          <p className="lq-reply__from">{C.replyFrom} <AuthorRef target={destination.target} /></p>
          <Markdown text={destination.reply} className="lq-reply__md" />
        </div>
      )}
    </>
  );
}

/** A review in progress, failed or never started, with one explicit way to ask again. Shared by the study review and the learning assessment. */
function ReviewProblem({ review, opKey, again, label }: { review: ArtifactReview | null; opKey: string; again: () => void; label: { failed: string; none: string; button: string } }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const op = useOperation<ReviewInput>(opKey);
  const failed = review?.status === 'failed' && review.error ? reviewErrorText(review.error, t) : null;
  return (
    <div className="lq-reply lq-reply--problem" role={op?.phase ? 'alert' : undefined}>
      <p>
        {op?.phase === 'uncertain' ? C.reviewUncertain
          : op?.phase === 'refused' ? <><strong>{C.reviewRefused}</strong> <Reason failure={op.failure} context="review" /></>
            : review?.status === 'failed' ? <><strong>{label.failed}</strong> {failed && <ReasonText text={failed.text} technical={failed.technical} />}</>
              : label.none}
      </p>
      <button type="button" className="lq-link lq-link--strong" onClick={again}>
        <RefreshCw size={13} aria-hidden="true" />{!review && !op ? label.button : C.reviewAgain}
      </button>
    </div>
  );
}

/** The verdict in words, then the feedback: only ever from a review with a result. */
function VerdictReply({ reply }: { reply: CardReply }) {
  const { t } = useI18n();
  if (reply.state !== 'completed' || !reply.verdict) return null;
  return <div className={`lq-reply lq-reply--${reply.verdict}`}><Markdown text={replyMarkdown(t.artifacts.card.verdict[reply.verdict], reply.feedback)} className="lq-reply__md" /></div>;
}

/** A study answer: « Relu par <relecteur> » and the verdict, or where its review stands. */
function ReviewDestination({ answer, question, artifactId, reload }: { answer: AnswerModel; question: Question; artifactId: string; reload: () => void }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const reply = answer.reply;
  const review = reply?.review ?? null;
  const opKey = reviewOpKey(answer.attempt.id);
  const op = useOperation<ReviewInput>(opKey);
  if (reply?.state === 'completed' && review && reply.verdict) {
    return (
      <>
        <p className="lq-route"><span>{C.reviewedBy} <ReviewerRef review={review} open={reviewOpens(question)} /></span></p>
        <VerdictReply reply={reply} />
      </>
    );
  }
  if (reply?.state === 'running' || op?.phase === 'sending') {
    return (
      <p className="lq-reply lq-reply--wait" role="status">
        <LoaderCircle size={14} className="spin" aria-hidden="true" />{review ? C.reviewing(providerName(review.provider, t)) : C.reviewingUnknown}
      </p>
    );
  }
  async function again() {
    // Your explicit request. No provider: the server's default reviewer, which the review then names.
    if (await requestStudyReview(artifactId, answer.attempt.id)) reload();
  }
  return <ReviewProblem review={review} opKey={opKey} again={() => void again()} label={{ failed: C.reviewFailed, none: C.notReviewed, button: C.sendReview }} />;
}

/**
 * The secondary effect of a practice answer sent to its author: a separate
 * learning assessment, only when you ask for it. Then the reviewer it
 * actually went to, and its verdict.
 */
function LearningAssessment({ answer, question, artifactId, reload }: { answer: AnswerModel; question: Question; artifactId: string; reload: () => void }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const opKey = reviewOpKey(answer.attempt.id);
  const op = useOperation<ReviewInput>(opKey);
  const offer = answer.learning;
  if (!offer) return null;
  const review = offer.kind === 'review' ? offer.review : null;
  async function assess() {
    if (await requestAssessment(artifactId, answer.attempt.id)) reload();
  }
  if (review?.status === 'completed' && answer.reply) {
    return (
      <div className="lq-learn">
        <p className="lq-route"><span>{C.learnedBy} <ReviewerRef review={review} open={reviewOpens(question)} /></span></p>
        <VerdictReply reply={answer.reply} />
      </div>
    );
  }
  if (review?.status === 'running' || op?.phase === 'sending') {
    return (
      <p className="lq-reply lq-reply--wait lq-learn" role="status">
        <LoaderCircle size={14} className="spin" aria-hidden="true" />{review ? C.learning(providerName(review.provider, t)) : C.reviewingUnknown}
      </p>
    );
  }
  if (!review && !op) {
    return (
      <p className="lq-learn">
        <button type="button" className="lq-link" title={C.learnTitle} onClick={() => void assess()}>{C.learn}</button>
      </p>
    );
  }
  return <div className="lq-learn"><ReviewProblem review={review} opKey={opKey} again={() => void assess()} label={{ failed: C.learnFailed, none: C.notReviewed, button: C.learn }} /></div>;
}

function EarlierAnswers({ model }: { model: CardModel }) {
  const { t, f } = useI18n();
  const C = t.artifacts.card;
  const now = useNow();
  return (
    <details className="lq-fold">
      <summary>{C.earlier(model.earlier.length)}</summary>
      <ol className="lq-earlier">
        {model.earlier.map(item => (
          <li key={item.attempt.id} className="lq-earlier__item">
            <p className="lq-answer__who" title={f.fullDateTime(item.attempt.createdAt)}>
              {C.yourAnswer(f.relativeTime(item.attempt.createdAt, now))}{!item.current && <> · {C.earlierQuestion}</>}
            </p>
            <p className="lq-answer__text">{item.attempt.text}</p>
            <EarlierOutcome item={item} />
          </li>
        ))}
      </ol>
    </details>
  );
}

/** What came back for an earlier answer, read-only: its destination in words, the author's reply, the verdict of a review. */
function EarlierOutcome({ item }: { item: AnswerModel }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const destination = item.destination;
  const verdict = item.reply?.state === 'completed' && item.reply.verdict
    ? <Markdown text={replyMarkdown(C.verdict[item.reply.verdict], item.reply.feedback)} className={`lq-reply__md lq-reply--${item.reply.verdict}`} />
    : null;
  if (destination.to === 'author') {
    return (
      <>
        <p className="lq-route">
          {destination.state === 'blocked' ? <span>{C.notSent}</span>
            : <><span>{C.answerTo} <AuthorRef target={destination.target} /></span><span className={`lq-route__state is-${destination.state}`}>{C.authorState[destination.state]}</span></>}
        </p>
        {destination.reply && <div className="lq-reply--author"><p className="lq-reply__from">{C.replyFrom} <AuthorRef target={destination.target} /></p><Markdown text={destination.reply} className="lq-reply__md" /></div>}
        {verdict}
      </>
    );
  }
  if (destination.to === 'none') return <p className="lq-reply lq-reply--quiet">{C.decisionSaved}</p>;
  if (verdict) return verdict;
  const state = item.reply?.state ?? 'none';
  return <p className="lq-reply lq-reply--quiet">{state === 'running' ? C.reviewingUnknown : state === 'failed' ? C.reviewFailed : C.notReviewed}</p>;
}

/** Everything about the answer that is not the answer or the reply, closed by default. */
function Details({ model, attempt, question }: { model: CardModel; attempt: ArtifactAttempt; question: Question }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const a = t.artifacts.attempts;
  const completed = attempt.reviews.filter(review => review.status === 'completed' && review.result !== 'ungraded');
  const disagree = new Set(completed.map(review => review.result)).size > 1;
  const graded = model.reply?.state === 'completed' && model.reply.verdict !== 'ungraded';
  return (
    <details className="lq-fold lq-details">
      <summary>{C.details}</summary>
      <ul className="lq-details__list">
        {model.details.map((item, index) => <DetailLine key={index} item={item} reviewOpen={reviewOpens(question)} />)}
        {!attempt.recorded && question.purpose === 'decision' && <li>{a.decisionNoRecord}</li>}
        {!attempt.recorded && question.purpose === 'practice' && model.reply?.state === 'completed' && !graded && <li>{a.ungradedNoRecord}</li>}
        {!attempt.recorded && disagree && <li>{a.disagree}</li>}
        <li>{t.artifacts.questions.reveal[question.revealPolicy]}</li>
      </ul>
    </details>
  );
}

function RouteLine({ route }: { route: ArtifactResponseRoute }) {
  const { t } = useI18n();
  const C = t.artifacts.card;
  const who = route.recipient === 'author' ? (route.target ? C.recipient.author : C.recipient.authorUnknown) : C.recipient[route.recipient];
  return (
    <li>
      {who}{route.recipient === 'author' && route.target && <> <NativeRef provider={route.target.provider} nativeId={route.target.nativeId} /></>}
      {' · '}{C.context[route.context]}
      {route.basis === 'legacy' && <> · {C.legacy}</>}
      {route.recipient === 'author' && route.learningEligible && <> · {C.learningEligible}</>}
    </li>
  );
}

function DetailLine({ item, reviewOpen }: { item: CardDetail; reviewOpen: boolean }) {
  const { t, f } = useI18n();
  const C = t.artifacts.card;
  const now = useNow();
  switch (item.kind) {
    case 'route': return <RouteLine route={item.route} />;
    case 'delivery': {
      const delivery = item.delivery;
      return (
        <li title={f.fullDateTime(delivery.updatedAt)}>
          {C.transport[delivery.transport ?? 'none']}
          {delivery.receiptId && <> · <span className="mono">{C.receipt(delivery.receiptId.slice(0, 8))}</span></>}
          {' · '}{C.updated(f.relativeTime(delivery.updatedAt, now))}
          {delivery.code && delivery.state !== 'queued' && <details className="atech"><summary>{t.artifacts.failures.technical}</summary>{(t.nativeChat.codes as Record<string, string>)[delivery.code] ?? <code>{delivery.code}</code>}</details>}
        </li>
      );
    }
    case 'review': {
      const review = item.review;
      const failed = review.status === 'failed' && review.error ? reviewErrorText(review.error, t) : null;
      return (
        <li>
          {item.assessment ? C.assessedBy : C.reviewedBy} <ReviewNativeId review={review} open={reviewOpen} /> · <span title={t.artifacts.attempts.modelTitle}>{C.model}</span>
          {' · '}<span title={f.fullDateTime(review.createdAt)}>{C.requested(f.relativeTime(review.createdAt, now))}</span>
          {review.finishedAt && <> · <span title={f.fullDateTime(review.finishedAt)}>{C.finished(f.relativeTime(review.finishedAt, now))}</span></>}
          {review.status === 'running' && <> · {C.running}</>}
          {review.status === 'failed' && <> · {C.failedAt}{failed?.technical && <details className="atech"><summary>{t.artifacts.failures.technical}</summary><code>{failed.technical}</code></details>}</>}
        </li>
      );
    }
    case 'basis': return <li title={t.artifacts.attempts.basisNote}>{C.basis(item.text)}</li>;
    case 'recorded': return (
      <li title={f.fullDateTime(item.recorded.at)}>
        {C.recorded(f.relativeTime(item.recorded.at, now))}
        {item.recorded.evidenceId && <> · <span className="mono" title={item.recorded.proof}>{C.proof(item.recorded.evidenceId)}</span></>}
      </li>
    );
    case 'assistance': return <li>{C.assistance(t.artifacts.answer.options[item.value])}</li>;
    case 'revision': return <li title={t.artifacts.attempts.sameQuestionTitle}>{C.revision(item.revision.slice(0, 12))}</li>;
    default: return null;
  }
}

/* ───────────── Writing and sending ───────────── */

/** Opened on request (« Nouvelle tentative »): the caret goes to the end of the text to rework. */
function focusAtEnd(field: HTMLTextAreaElement | null) {
  if (!field || field.ownerDocument.activeElement === field) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

function AnswerEditor({ detail, question, route, reload, again, autoFocus = false, onSent, onClose }: {
  detail: ArtifactDetail; question: Question; route: ArtifactResponseRoute; reload: () => void; again: boolean; autoFocus?: boolean; onSent: () => void; onClose: (() => void) | null;
}) {
  const { t, f } = useI18n();
  const d = t.artifacts.draft;
  const s = t.artifacts.answer;
  const C = t.artifacts.card;
  const now = useNow();
  const id = useId();
  const artifactId = detail.artifact.id;
  const revision = detail.artifact.revision;
  const server = detail.drafts.find(draft => draft.questionId === question.id && draft.revision === revision);
  const entry = useArtifactDraft(artifactId, revision, question.id, server, reload);
  const opKey = answerOpKey(artifactId, revision, question.id);
  const op = useOperation<AnswerInput>(opKey);
  const [assistance, setAssistance] = useState<LearningAssistance>('unknown');
  const [notice, setNotice] = useState<string | null>(null);
  const sending = op?.phase === 'sending';
  const locked = sending || op?.phase === 'uncertain';
  const over = entry.text.length > DRAFT_MAX;

  const action = primaryAction(route);
  const author = useConversation(route.target);
  const label = action === 'author' ? C.sendTo(author.name ?? C.theAuthor) : action === 'save' ? C.save : action === 'review' ? C.sendReview : C.sendDecision;

  /*
   * The server saved the answer and already sent it where the question says
   * (its author, a review, or nowhere). Nothing else is asked from here: the
   * page reads the route and its receipts again.
   */
  function sent() {
    setAssistance('unknown'); onSent(); reload();
  }

  async function send() {
    setNotice(null);
    if (!entry.text.trim()) { setNotice(s.empty); return; }
    if (over) { setNotice(t.artifacts.failures.reasons.tooLarge); return; }
    const saved = await flushDraft(entry.key);
    if (!saved || saved.status !== 'clean' || saved.base.version === 0 || !saved.base.text.trim()) { setNotice(s.blocked); return; }
    // Exactly the text on screen, which is the server's saved version.
    const result = await submitAnswer(artifactId, {
      questionId: question.id, revision, draftVersion: saved.base.version, text: saved.base.text, assistance, requestId: newIdentity(),
    });
    if (result) sent();
  }

  async function retry() {
    if (await retryAnswer(artifactId, revision, question.id)) sent();
  }

  return (
    <form className="aeditor" onSubmit={event => { event.preventDefault(); void send(); }}>
      {entry.recovered && (
        <div className="anote anote--info" role="status">
          <ArchiveRestore size={13} aria-hidden="true" />
          <span>{d.recovered(f.relativeTime(entry.recovered.at, now))} <span className="muted">{d.recoveredNote}</span></span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => resolveRecovered(entry.key, true)}>{d.useRecovered}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => resolveRecovered(entry.key, false)}>{d.discardRecovered}</button>
        </div>
      )}
      {entry.status === 'conflict' && <ConflictNote entry={entry} reload={reload} />}

      <label className="sr-only" htmlFor={id}>{d.label}</label>
      {/* No maxLength: the browser would cut a paste silently. Over the limit, the text stays and is simply not saved until shortened. */}
      <textarea id={id} className={`textarea aeditor__input lq-input${over ? ' is-over' : ''}`} rows={3} value={locked ? op!.input.text : entry.text} readOnly={locked}
        ref={autoFocus ? focusAtEnd : undefined}
        placeholder={again ? C.another : d.placeholder} aria-describedby={`${id}-state`} aria-invalid={over || undefined} onChange={event => editDraft(entry.key, event.target.value)} />

      {entry.kept && (
        <div className="akept">
          <p className="akept__title">{d.kept}</p>
          <pre className="akept__text">{entry.kept}</pre>
          <div className="akept__actions">
            <CopyButton value={entry.kept} label={d.copyKept} text={d.copyKept} />
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => restoreKept(entry.key)}>{d.restoreKept}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => dropKept(entry.key)}>{d.dropKept}</button>
          </div>
        </div>
      )}

      <div className="lq-actions">
        {op?.phase === 'uncertain'
          ? <button type="button" className="btn btn--primary btn--sm" onClick={() => void retry()}><RefreshCw size={13} aria-hidden="true" />{s.retry}</button>
          : (
            <button type="submit" className="btn btn--primary btn--sm lq-send" disabled={sending || over || entry.status === 'conflict' || !entry.text.trim()}
              title={action === 'save' ? C.saveTitle : action === 'author' ? label : undefined} data-action={action}>
              {sending && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
              <span className="lq-send__label">{sending ? C.sending : label}</span>
            </button>
          )}
        {offersTutorHelp(route) && <AskTutor detail={detail} question={question} />}
        {onClose && <button type="button" className="lq-link lq-actions__end" onClick={onClose}>{C.close}</button>}
      </div>
      <div className="aeditor__state">
        <DraftStatusLine entry={entry} id={`${id}-state`} locked={locked} />
        <label className="aeditor__help" title={s.assistanceNote}>
          <span>{C.help}</span>
          <Select className="aeditor__select" value={locked ? op!.input.assistance : assistance} disabled={locked}
            onChange={event => setAssistance(event.target.value as LearningAssistance)}>
            {ASSISTANCE.map(value => <option key={value} value={value}>{s.options[value]}</option>)}
          </Select>
        </label>
        {entry.text.length > DRAFT_MAX * 0.8 && (
          <span className={`aeditor__count${over ? ' is-over' : ''}`} title={d.countTitle}>{d.count(entry.text.length, DRAFT_MAX)}</span>
        )}
      </div>
      {op?.phase === 'uncertain' && <p className="anote anote--warn" role="alert"><TriangleAlert size={13} aria-hidden="true" /><span>{s.uncertain}</span></p>}
      {op?.phase === 'refused' && (
        <p className="anote anote--danger" role="alert">
          <CircleAlert size={13} aria-hidden="true" /><span><strong>{s.refused}</strong> <Reason failure={op.failure} context="answer" /></span>
          <button type="button" className="icon-btn icon-btn--sm" aria-label={s.dismiss} onClick={() => dismissOperation(opKey)}><X size={13} aria-hidden="true" /></button>
        </p>
      )}
      {notice && <p className="anote anote--warn" role="status"><TriangleAlert size={13} aria-hidden="true" /><span>{notice}</span></p>}
    </form>
  );
}

function DraftStatusLine({ entry, id, locked }: { entry: DraftEntry; id: string; locked: boolean }) {
  const { t, f } = useI18n();
  const d = t.artifacts.draft;
  const now = useNow();
  let content;
  if (locked) content = <span>{d.readOnly}</span>;
  else switch (entry.status) {
    case 'clean': content = entry.base.version > 0 && entry.base.savedAt
      ? <span title={f.fullDateTime(entry.base.savedAt)}><CircleCheck size={12} aria-hidden="true" />{d.saved(f.relativeTime(entry.base.savedAt, now), entry.base.version)}</span>
      : null; break;
    case 'dirty': content = <span>{d.dirty}</span>; break;
    case 'saving': content = <span><LoaderCircle size={12} className="spin" aria-hidden="true" />{d.saving}</span>; break;
    case 'uncertain': content = <><span className="is-warn"><TriangleAlert size={12} aria-hidden="true" />{d.uncertain}</span>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => void retryDraft(entry.key)}>{d.retry}</button></>; break;
    case 'error': {
      const tooLong = entry.text.length > DRAFT_MAX;
      content = <><span className="is-danger"><CircleAlert size={12} aria-hidden="true" />{entry.failure ? <Reason failure={entry.failure} context="draft" /> : d.error}</span>
        {!tooLong && <button type="button" className="btn btn--ghost btn--sm" onClick={() => saveAgain(entry.key)}>{d.saveAgain}</button>}</>;
      break;
    }
    case 'conflict': content = <span className="is-warn"><TriangleAlert size={12} aria-hidden="true" />{d.conflictTitle}</span>; break;
  }
  return <p id={id} className="adraft-state" aria-live="polite">{content}</p>;
}

function ConflictNote({ entry, reload }: { entry: DraftEntry; reload: () => void }) {
  const { t, f } = useI18n();
  const d = t.artifacts.draft;
  const now = useNow();
  const theirs = entry.theirs;
  return (
    <div className="aconflict" role="alert">
      <p className="aconflict__title"><TriangleAlert size={14} aria-hidden="true" />{d.conflictTitle}</p>
      <p className="aconflict__text">{d.conflictText}</p>
      {theirs
        ? <>
          <p className="aconflict__meta">{d.theirs(f.relativeTime(theirs.savedAt, now), theirs.version)}</p>
          <pre className="aconflict__theirs">{theirs.text}</pre>
          <div className="aconflict__actions">
            <button type="button" className="btn btn--secondary btn--sm" title={d.loadTheirsHint} onClick={() => loadTheirs(entry.key)}>{d.loadTheirs}</button>
            <button type="button" className="btn btn--ghost btn--sm" title={d.keepMineHint} onClick={() => keepMine(entry.key)}>{d.keepMine}</button>
          </div>
        </>
        : (
          <p className="aconflict__meta">
            <LoaderCircle size={12} className="spin" aria-hidden="true" />{d.conflictReading}
            <button type="button" className="btn btn--ghost btn--sm" onClick={reload}><RefreshCw size={12} aria-hidden="true" />{d.reload}</button>
          </p>
        )}
    </div>
  );
}

/* ───────────── Recording ───────────── */

/**
 * The one action after a graded reply: recording it in the learning record,
 * offered only where the record can accept it (a graded review of a practice
 * answer, nothing recorded yet, no disagreement among its reviews). Once
 * recorded, the receipt lives in « Détails ».
 */
function RecordControl({ review, attempt, question, artifactId, reload }: {
  review: ArtifactReview; attempt: ArtifactAttempt; question: Question; artifactId: string; reload: () => void;
}) {
  const { t } = useI18n();
  const a = t.artifacts.attempts;
  const opKey = recordOpKey(attempt.id, review.id);
  const op = useOperation<RecordInput>(opKey);
  const call = (input: RecordInput) => api.artifactRecord(artifactId, input);
  const graded = attempt.reviews.filter(item => item.status === 'completed' && item.result !== 'ungraded');
  const disagree = new Set(graded.map(item => item.result)).size > 1;
  if (attempt.recorded || question.purpose === 'decision' || review.result === 'ungraded' || disagree) return null;
  const busy = op?.phase === 'sending';
  async function record() {
    const result = op?.phase === 'uncertain'
      ? await retryOperation(opKey, call)
      : await runOperation(opKey, { attemptId: attempt.id, reviewId: review.id, requestId: newIdentity() }, call);
    if (result) reload();
  }
  return (
    <div className="lq-record">
      <button type="button" className="lq-link" title={a.recordTitle} disabled={busy} onClick={() => void record()}>
        {busy && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
        {busy ? a.recording : op?.phase === 'uncertain' ? a.retry : a.record}
      </button>
      {op?.phase === 'uncertain' && <span className="lq-record__note is-warn" role="alert">{a.recordUncertain}</span>}
      {op?.phase === 'refused' && (
        <span className="lq-record__note is-danger" role="alert"><strong>{a.recordRefused}</strong> <Reason failure={op.failure} context="record" />
          <button type="button" className="icon-btn icon-btn--sm" aria-label={t.artifacts.answer.dismiss} onClick={() => dismissOperation(opKey)}><X size={12} aria-hidden="true" /></button>
        </span>
      )}
    </div>
  );
}
