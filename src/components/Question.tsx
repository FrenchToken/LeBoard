import { CardContent } from './DecisionCard';
import { agentLabel } from '../../shared/work-areas';
import { firstSentence } from '../lib/cardGroups';
import { privateName, privateNameOrNull } from '../lib/privateName';
import { cardOrder } from '../../shared/card-order';
import { systemText } from '../i18n/system';
import { Component, lazy, Suspense, type ReactNode, useState } from 'react';
import { ArrowUpRight, CircleCheck, CircleDashed, CornerDownRight, GitFork, Link2, MapPin, Plug, TriangleAlert, Unplug } from 'lucide-react';
import type { InputRequest, QuestionBlock, QuestionDocument, QuestionPart } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import { Link, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { agentName } from '../lib/agents';
import { providerName } from '../lib/sessions';
import { actionClosureOf, activityOf, documentOf, isInferredClosure, summarizeBlocks, useAttention } from '../lib/attention';
import { folderTails, isTaskOnly, parentConversationOf, parentLink } from '../lib/roster';
import { shownStakes } from '../../shared/question-stakes';
import { Markdown } from './Markdown';
import { RecommendationReveal } from './Recommendation';
import { CopyButton } from './Copy';
import { ExpandableAnswer } from './ExpandableAnswer';
import { askerProviderOf, formatAskerBadge } from '../lib/questionCard';
import { InlineFormattedText } from './InlineFormattedText';
import { ProviderGlyph } from './Glyphs';
import { CardScenePanel } from './CardPreview';
/** #384: a figure block alone shows the case with nothing chosen (ContextBlocks groups a figure's option states). */
const sceneOf = ({ type: _type, when: _when, ...scene }: Extract<QuestionBlock, { type: 'figure' }>) => scene;
/** #384: the ref renderer draws pages, documents and files; it loads with the first ref block, not with every card. */
const RefView = lazy(() => import('./CardRef').then(module => ({ default: module.RefView })));

/*
 * A question has two layers that never mix. The board frame (who asked, when,
 * where an answer goes, what was saved) is the board's own statement. The
 * card inside it is the agent's text, signed with its name: it is declarative
 * data rendered by the board, so it cannot draw a button or an approval.
 */

/* ───────────── Board facts ───────────── */

/**
 * Who asked, from where, since when, and when the asking tool last checked
 * for an answer. `waitingClient.connected` only means that check was recent:
 * it is not a live connection, and its time is not when the tool went away.
 * Facts only.
 */
export function RequestFacts({ request, asker, compact = false }: { request: InputRequest; asker: AgentSession | null; compact?: boolean }) {
  const { t, f } = useI18n();
  const { snapshot, index } = useWorkspace();
  const { isUnavailable } = useAttention();
  const now = useNow();
  const a = t.attention.facts;
  const sessions = snapshot?.sessions ?? [];
  const parent = asker ? parentLink(asker, sessions, index.sessions) : null;
  const tail = asker?.directory ? folderTails(sessions.map(s => s.directory)).get(asker.directory) ?? null : null;
  const client = request.waitingClient;
  return (
    <div className={`qfacts${compact ? ' qfacts--compact' : ''}`}>
      <p className="qfacts__who">
        {asker ? <>
          <ProviderGlyph provider={asker.provider} size={13} />
          <Link to={paths.agents(asker.id)} className="qfacts__name" title={a.openAgent}>{agentName(asker)}</Link>
          <span className="sr-only">{providerName(asker.provider, t)}</span>
          {asker.project && <span className="qfacts__where">{privateName(asker.project.name)}</span>}
          {tail && <span className="qfacts__where mono" title={privateNameOrNull(asker.directory) ?? undefined}>{privateName(tail)}</span>}
          {asker.archived && <span className="tag" title={a.archivedTitle}>{a.archived}</span>}
        </> : <span className="qfacts__name" title={a.unknownAskerTitle}>{formatAskerBadge(request, null, null, request.asker.role ? t.mainAgents.role[request.asker.role] : null).label || agentLabel(null, askerProviderOf(request.asker.sessionId, null))}</span>}
        <span className="qfacts__time" title={a.evidence(systemText(request.evidence.source, t.locale), f.fullDateTime(request.evidence.observedAt))}>
          {a.asked(f.relativeTime(request.askedAt, now))}
        </span>
      </p>
      {parent && (
        <p className="qfacts__line" title={parent.relation === 'spawn' ? undefined : a.inConversationTitle}>
          <CornerDownRight size={12} aria-hidden="true" />
          <span>{parent.relation === 'spawn' ? a.launchedBy : a.inConversation}</span>
          <Link to={paths.agents(parent.session.id)} className="qfacts__link">{agentName(parent.session)}</Link>
          {asker && isTaskOnly(asker) && <span className="muted">{a.taskOnly}</span>}
        </p>
      )}
      {request.asker.attribution === 'connection' && (
        <p className="qfacts__line qfacts__line--caveat"><Link2 size={12} aria-hidden="true" /><span>{a.attributionConnection}</span></p>
      )}
      {!compact && client && request.origin === 'board-tool' && !request.closed && (
        <p className={`qfacts__line${client.connected ? '' : ' qfacts__line--caveat'}`} title={f.fullDateTime(client.seenAt)}>
          {client.connected ? <Plug size={12} aria-hidden="true" /> : <Unplug size={12} aria-hidden="true" />}
          <span>{client.connected ? a.clientConnected(f.relativeTime(client.seenAt, now)) : a.clientGone(f.relativeTime(client.seenAt, now))}</span>
        </p>
      )}
      {request.follows && (
        <p className="qfacts__line"><GitFork size={12} aria-hidden="true" /><Link to={paths.inbox(request.follows)} className="qfacts__link">{a.follows}</Link></p>
      )}
      {isUnavailable(request.id) && (
        <p className="qfacts__line qfacts__line--caveat"><TriangleAlert size={12} aria-hidden="true" /><span>{a.unavailable}</span></p>
      )}
    </div>
  );
}

/** Kind, origin and purpose as short labels. Reported and practice never look like a live decision. */
export function RequestLabels({ request }: { request: InputRequest }) {
  const { t } = useI18n();
  const a = t.attention;
  const doc = documentOf(request);
  const activity = activityOf(request);
  return (
    <span className="qlabels">
      {/* The card's first line already says blocker or participation. Only a native permission needs its own word. */}
      {request.kind === 'permission' && <span className={`qlabel qlabel--${request.kind}`}>{a.kind[request.kind]}</span>}
      {request.origin === 'reported' && <span className="qlabel qlabel--reported" title={a.originHint.reported}>{a.origin.reported}</span>}
    </span>
  );
}

/* ───────────── The agent's text ───────────── */

export interface StepPick { selected: string | null; onPick: (id: string | null) => void; disabled: boolean }

/**
 * The question as the agent wrote it. `summaryOnly`: traces and code are
 * named, not shown (popup); `showOptions`: a read-only list when no form
 * shows them; `chosen`: the saved choice, highlighted.
 */
export function QuestionContent({ request, asker, summaryOnly = false, showOptions = false, chosen = null, stepPick, headingLevel = 2, bare = false, today = false }: {
  /** The popup: no "written by" line and no card frame; the dialog title already names the asker. */
  bare?: boolean;
  /** Today puts the context before the question. The Inbox retains its existing presentation. */
  today?: boolean;
  request: InputRequest;
  asker: AgentSession | null;
  summaryOnly?: boolean;
  showOptions?: boolean;
  chosen?: string | null;
  stepPick?: StepPick;
  headingLevel?: 2 | 3;
}) {
  const { t, f } = useI18n();
  const doc = documentOf(request);
  const by = asker ? agentName(asker) : t.attention.card.anAgent;
  const stakes = shownStakes(request);
  const now = useNow();
  return (
    <section className={`qcard${doc ? ` qcard--${doc.purpose}` : ''}${doc?.parts ? ' qcard--parts' : ''}${bare ? ' qcard--bare' : ''}`} aria-label={t.attention.card.label(by)}>
      {stakes && <p className={`qcard__stakes qcard__stakes--${stakes}`}>{t.attention.card.stakes[stakes]}</p>}
      {!bare && <p className="qcard__by">{t.attention.card.writtenBy(by)}{asker?.spawnedBy && <SubAgentOf parentId={asker.spawnedBy.parentSessionId} />}{doc?.ticket?.ticket ? ` · ${doc.ticket.ticket}` : ''} · {f.relativeTime(request.askedAt, now)}</p>}
      {doc
        ? <DocumentBody doc={doc} request={request} cardId={request.id} summaryOnly={summaryOnly} showOptions={showOptions} chosen={chosen} stepPick={stepPick} headingLevel={headingLevel} today={today} />
        : <PlainBody request={request} showOptions={showOptions} chosen={chosen} />}
    </section>
  );
}

/** A sub-agent says who started it: he may not know its name. */
function SubAgentOf({ parentId }: { parentId: string }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const parent = index.sessions.get(parentId);
  return parent ? <> · {t.attention.card.subAgentOf(agentName(parent))}</> : null;
}

function PlainBody({ request, showOptions, chosen }: { request: InputRequest; showOptions: boolean; chosen: string | null }) {
  return <>
    {request.context && <div className="qcard__lead"><Markdown text={request.context} /></div>}
    <Markdown text={request.text} className="qcard__plain" />
    {showOptions && request.options.length > 0 && (
      <ul className="qopts qopts--read">
        {request.options.map(option => <li key={option.id} className={chosen === option.id ? 'is-chosen' : undefined}><span className="qopts__label">{option.label}</span></li>)}
      </ul>
    )}
  </>;
}

/** The long text of a card with a drawing: there if he wants it, out of the way if not. */
export function CardDetails({ doc }: { doc: QuestionDocument }) {
  const { t } = useI18n();
  const context = Array.isArray(doc.context) ? doc.context : [];
  if (!doc.why?.trim() && context.length === 0) return null;
  return (
    <details className="qcard__details">
      <summary>{t.attention.card.details}</summary>
      {doc.why?.trim() && <div className="qcard__lead"><Markdown text={doc.why} /></div>}
      {context.length > 0 && <div className="qcard__context">{context.map((block, i) => <BlockView key={i} block={block} />)}</div>}
    </details>
  );
}

function DocumentBody({ doc, request, cardId, summaryOnly, showOptions, chosen, stepPick, headingLevel, today }: {
  cardId: string;
  /** Lot 2C: the card whose content blocks take a follow-up. */
  request?: InputRequest;
  doc: QuestionDocument; summaryOnly: boolean; showOptions: boolean; chosen: string | null; stepPick?: StepPick; headingLevel: 2 | 3; today: boolean;
}) {
  const [showRecommendation, setShowRecommendation] = useState(false);
  const { t } = useI18n();
  const c = t.attention.card;
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  const context = Array.isArray(doc.context) ? doc.context : [];
  const summary = summarizeBlocks(context);
  const practice = doc.purpose === 'practice';
  return <>
    {!today && <Heading className="qcard__title"><InlineFormattedText text={doc.title} /></Heading>}
    {/* He comes back after hours and has forgotten the chat: where it comes from and where it stands, before anything else. */}
    {(doc.comesFrom?.trim() || doc.standsNow?.trim()) && <dl className="qcard__recap">
      {doc.comesFrom?.trim() && <div><dt>{c.comesFrom}</dt><dd>{doc.comesFrom}</dd></div>}
      {doc.standsNow?.trim() && <div><dt>{c.standsNow}</dt><dd>{doc.standsNow}</dd></div>}
    </dl>}
    {/* With a drawing, the question comes next. He reads by looking: the long text folds under the options (CardDetails). */}
    {today && !doc.parts && <Heading className="qcard__ask">{doc.ask}</Heading>}
    {!today && doc.preview && doc.ask.trim() !== doc.title.trim() && <div className="qcard__ask"><Markdown text={doc.ask} /></div>}
    {/* Read like a message: what happens and why first, then the case, then the one question. */}
    { }
    {!doc.preview && doc.why?.trim() && <div className="qcard__lead"><Markdown text={doc.purpose === 'decision' ? firstSentence(doc.why, 240) : doc.why} /></div>}
    {Array.isArray(doc.terms) && doc.terms.length > 0 && <div className="qcard__section">
      <p className="qcard__label">{c.terms}</p>
      <dl className="qterms">
        {doc.terms.map((term, i) => <div key={`${term.term}-${i}`}><dt><code className="md-code">{term.term}</code></dt><dd>{term.meaning}</dd></div>)}
      </dl>
    </div>}
    {!doc.preview && (doc.purpose !== 'decision' || !!doc.parts) && context.length > 0 && (summaryOnly && (summary.steps || summary.code || summary.other)
      ? <>
        {context.filter(block => block.type === 'text').map((block, i) => <BlockView key={`t${i}`} block={block} />)}
        <p className="qcard__summary">{c.summary(summary.steps, summary.code, summary.other)}</p>
      </>
      : <div className="qcard__context">
        {context.map((block, i) => <BlockView key={i} block={block} stepPick={stepPick} />)}
      </div>)}
    {!today && !doc.preview && <div className="qcard__ask"><Markdown text={doc.ask} /></div>}
    {showOptions && doc.parts && <ol className="qparts-read">{doc.parts.map(part => <ReadPart key={part.id} part={part} cardId={cardId} practice={practice} />)}</ol>}
    {showOptions && Array.isArray(doc.options) && doc.options.length > 0 && (
      <ul className="qopts qopts--read" aria-label={c.options}>
        {cardOrder(cardId, doc.options).map(option => (
          <li key={option.id} className={chosen === option.id ? 'is-chosen' : undefined}>
            <span className="qopts__label">{option.label}{chosen === option.id && <span className="qopts__chosen">{c.chosen}</span>}</span>
            {option.consequence && <span className="qopts__line">{option.consequence}</span>}
            {option.cost && <span className="qopts__line qopts__line--cost">{c.cost(option.cost)}</span>}
          </li>
        ))}
      </ul>
    )}
    {showOptions && doc.content && <CardContent blocks={doc.content} request={request} />}
    {showOptions && !practice && doc.options && <RecommendationReveal options={doc.options} open={showRecommendation} onToggle={() => setShowRecommendation(on => !on)} />}
  </>;
}

function ReadPart({part,cardId,practice}:{part:QuestionPart;cardId:string;practice:boolean}) {
  const {t}=useI18n();
  const [reveal,setReveal]=useState(false);
  return <li className="qpart-read">
    <h3>{part.title ?? part.ask}</h3>
    {part.title && <Markdown text={part.ask} />}
    {part.options && <ul className="qopts qopts--read">{cardOrder(`${cardId}:${part.id}`,part.options).map(option=><li key={option.id}>
      <span className="qopts__label">{option.label}</span>
      {option.consequence && <span className="qopts__line">{option.consequence}</span>}
    </li>)}</ul>}
    {!practice && part.options && <RecommendationReveal options={part.options} open={reveal} onToggle={()=>setReveal(!reveal)} />}
  </li>;
}

/* ───────────── Blocks ───────────── */

class BlockBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function fallbackText(block: unknown): string | null {
  const value = (block as { fallback?: unknown } | null)?.fallback;
  return typeof value === 'string' && value.trim() ? value : null;
}

function PlainFallback({ text, note }: { text: string | null; note: string }) {
  return (
    <div className="qfallback">
      <p className="qfallback__note">{note}</p>
      {text && <pre className="qfallback__text">{text}</pre>}
    </div>
  );
}

/** Known blocks render; anything else shows only its plain fallback text. Nothing is ever run. */
export function BlockView({ block, stepPick }: { block: QuestionBlock; stepPick?: StepPick }) {
  const { t } = useI18n();
  const c = t.attention.card;
  const type = typeof (block as { type?: unknown }).type === 'string' ? (block as { type: string }).type : '?';
  return (
    <BlockBoundary fallback={<PlainFallback text={fallbackText(block)} note={c.blockFailed} />}>
      {block.type === 'text' ? <Markdown text={String(block.md ?? '')} />
        : block.type === 'steps' ? <StepsBlock block={block} pick={stepPick} />
        : block.type === 'code' ? <CodeBlock block={block} />
        : block.type === 'fallback' ? <PlainFallback text={fallbackText(block)} note={c.fallbackNote(String(block.format ?? ''))} />
        : block.type === 'ref' ? <Suspense fallback={null}><RefView block={block} /></Suspense>
        : block.type === 'figure' ? <CardScenePanel still preview={{ today: sceneOf(block), options: {} }} viewing={null} />
        : <PlainFallback text={fallbackText(block)} note={fallbackText(block) ? c.fallbackNote(type) : c.partHidden(type)} />}
    </BlockBoundary>
  );
}

type StepsData = Extract<QuestionBlock, { type: 'steps' }>;
type CodeData = Extract<QuestionBlock, { type: 'code' }>;

function StepsBlock({ block, pick }: { block: StepsData; pick?: StepPick }) {
  const { t } = useI18n();
  const c = t.attention.card;
  if (!Array.isArray(block.steps)) throw new Error('steps');
  const interactive = pick !== undefined;
  return (
    <figure className="qsteps">
      <figcaption className="qcard__label">{block.title || c.stepsTitle}</figcaption>
      <ol className="qsteps__list" role={interactive ? 'radiogroup' : undefined} aria-label={interactive ? c.pickStep : undefined}>
        {block.steps.map((step, i) => {
          const choose = pick;
          const selected = choose?.selected === step.id;
          const body = <>
            <span className="qsteps__no" aria-hidden="true">{i + 1}</span>
            <span className="qsteps__body">
              {step.actor && <span className="qsteps__actor">{step.actor}</span>}
              <span className="qsteps__text">{step.text}</span>
              {step.code && <code className="qsteps__code">{step.code}</code>}
            </span>
            {step.mark && <span className={`qsteps__mark qsteps__mark--${step.mark}`}>
              {step.mark === 'here' ? <MapPin size={11} aria-hidden="true" /> : <GitFork size={11} aria-hidden="true" />}{c.mark[step.mark]}
            </span>}
          </>;
          return (
            <li key={step.id} className={`qsteps__item${step.mark ? ` is-${step.mark}` : ''}${selected ? ' is-picked' : ''}`}>
              {choose
                ? <button type="button" role="radio" aria-checked={selected} className="qsteps__pick" disabled={choose.disabled}
                  aria-label={c.stepLabel(i + 1, step.text)} onClick={() => choose.onPick(selected ? null : step.id)}>{body}</button>
                : <div className="qsteps__static">{body}</div>}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

function CodeBlock({ block }: { block: CodeData }) {
  const { t } = useI18n();
  const c = t.attention.card;
  const source = String(block.source ?? '');
  const highlight = new Set(Array.isArray(block.highlight) ? block.highlight : []);
  return (
    <figure className="md-pre qcode">
      <figcaption className="md-pre__bar">
        <span className="qcode__meta">
          <span>{block.lang || t.markdown.text}</span>
          {/* A reference shown for reading; the board never opens it. */}
          {block.ref?.path && <span className="qcode__ref" title={c.refTitle}>{block.ref.path}{block.ref.commit ? ` @ ${block.ref.commit.slice(0, 10)}` : ''}</span>}
        </span>
        <CopyButton value={source} label={t.markdown.copyCode} />
      </figcaption>
      <pre><code>{source.split('\n').map((line, i) => (
        <span key={i} className={`qcode__line${highlight.has(i + 1) ? ' is-hl' : ''}`}><span className="qcode__no" aria-hidden="true">{i + 1}</span>{line || ' '}{'\n'}</span>
      ))}</code></pre>
    </figure>
  );
}

/* ───────────── After the fact ───────────── */

/** The saved answer, word for word as the asking tool receives it, and how far it got. */
export function AnswerReceipt({ request }: { request: InputRequest }) {
  const { t, f } = useI18n();
  const { index } = useWorkspace();
  const now = useNow();
  const answer = request.answer;
  if (!answer) return null;
  const r = t.attention.receipt;
  const doc = documentOf(request);
  const optionLabel = answer.choice ? (doc?.options?.find(option => option.id === answer.choice)?.label ?? request.options.find(option => option.id === answer.choice)?.label ?? answer.choice) : null;
  const stepIndex = answer.step ? (doc?.context ?? []).flatMap(block => (block.type === 'steps' ? block.steps : [])).findIndex(step => step.id === answer.step) : -1;
  const target = index.sessions.get(answer.deliveredTo);
  const collected = answer.collected;
  return (
    <section className="qreceipt" aria-label={r.label}>
      <p className="qreceipt__head">
        <CircleCheck size={15} aria-hidden="true" />
        <strong>{r.saved(f.relativeTime(answer.savedAt, now))}</strong>
        <span className="muted" title={f.fullDateTime(answer.savedAt)}>{r.revision(answer.revision)}</span>
      </p>
      <p className="qreceipt__route">
        {r.route(t.attention.route[answer.route])}{' '}
        {target ? <Link to={paths.agents(target.id)} className="qfacts__link">{agentName(target)}</Link> : <span>{agentLabel(null, answer.deliveredTo.startsWith('codex:') ? 'codex' : answer.deliveredTo.startsWith('claude:') ? 'claude' : 'other')}</span>}
      </p>
      {answer.route === 'via-parent' && <p className="qreceipt__note">{r.viaParent}</p>}
      {(optionLabel || stepIndex >= 0) && (
        <p className="qreceipt__choice">
          {optionLabel && <span>{r.choice(optionLabel)}</span>}
          {stepIndex >= 0 && <span>{r.step(stepIndex + 1)}</span>}
        </p>
      )}
      <div className="qreceipt__rendered">
        <div className="qreceipt__bar"><span>{r.rendered}</span><CopyButton value={answer.rendered} label={r.copyRendered} /></div>
        <ExpandableAnswer><pre>{answer.rendered}</pre></ExpandableAnswer>
      </div>
      <ol className="qprogress" aria-label={r.progress}>
        <li className="is-done"><CircleCheck size={13} aria-hidden="true" /><span>{r.stepSaved}</span><time dateTime={answer.savedAt}>{f.clockTime(answer.savedAt)}</time></li>
        <li className={collected ? 'is-done' : 'is-waiting'}>
          {collected ? <CircleCheck size={13} aria-hidden="true" /> : <CircleDashed size={13} aria-hidden="true" />}
          <span>{collected ? r.collected[collected.evidence] : r.notCollected}</span>
          {collected && <time dateTime={collected.at}>{f.clockTime(collected.at)}</time>}
        </li>
        {collected && (
          <li className={answer.outcome ? 'is-done' : 'is-waiting'}>
            {answer.outcome ? <CircleCheck size={13} aria-hidden="true" /> : <CircleDashed size={13} aria-hidden="true" />}
            <span>{answer.outcome ? r.outcome[answer.outcome.state] : r.notSettled}{answer.outcome?.note ? `: ${answer.outcome.note}` : ''}</span>
            {answer.outcome && <time dateTime={answer.outcome.at}>{f.clockTime(answer.outcome.at)}</time>}
          </li>
        )}
      </ol>
      {request.roleMoves?.map(move => <p key={`${move.to}:${move.at}`} className="qreceipt__note">{r.roleMove(move.role)} · <time dateTime={move.at} title={f.fullDateTime(move.at)}>{f.clockTime(move.at)}</time></p>)}
      {!collected && <p className="qreceipt__note">{r.notCollectedNote}</p>}
      {answer.uncertain && <p className="qreceipt__warn" role="status"><TriangleAlert size={13} aria-hidden="true" />{r.uncertain}</p>}
      {request.closed && <ClosedNote request={request} />}
    </section>
  );
}

/** Your chat message that the asking agent linked to this card, as the board checked it in that conversation. */
export function ChatAnswerReceipt({ request }: { request: InputRequest }) {
  const { t, f } = useI18n();
  const now = useNow();
  // A native prompt's answer read from its own tool result reads the same way, with its own source.
  const answer = request.chatAnswer ?? (request.conversationAnswer ? { ...request.conversationAnswer, revision: request.revision } : null);
  if (!answer) return null;
  const r = t.attention.receipt;
  return (
    <section className="qreceipt" aria-label={r.label}>
      <p className="qreceipt__head">
        <CircleCheck size={15} aria-hidden="true" />
        <strong title={f.fullDateTime(answer.at)}>{r.chatSaved(f.relativeTime(answer.at, now))}</strong>
        <span className="muted">{r.revision(answer.revision)}</span>
      </p>
      <p className="qreceipt__route">{request.chatAnswer ? request.chatAnswer.via === 'chat-question' ? r.chatQuestionSource : r.chatSource : r.conversationSource}</p>
      <div className="qreceipt__rendered">
        <div className="qreceipt__bar"><span>{request.chatAnswer?.via === 'chat-question' ? r.chatQuestionText : r.chatText}</span><CopyButton value={answer.text} label={r.copyRendered} /></div>
        <ExpandableAnswer><pre>{answer.text}</pre></ExpandableAnswer>
      </div>
    </section>
  );
}

/** Why a question is closed. Closing by you is a dismissal, never an answer. */
export function ClosedNote({ request }: { request: InputRequest }) {
  const { t, f } = useI18n();
  const now = useNow();
  if (!request.closed) return null;
  const c = t.attention.closed;
  const by = request.closed.by;
  // A calendar action says how it ended from its own state: verified by the server, or your local Done. Never as if an agent had answered.
  const closure = actionClosureOf(request);
  const at = closure === 'verified' ? request.action?.verifiedAt ?? request.closed.at : request.closed.at;
  const text = closure ? t.attention.act[closure === 'verified' ? 'closedVerified' : 'closedDone']
    : by === 'user' ? (request.answer ? c.user : request.origin === 'board-tool' ? c.userDismissed : c.userOther)
      : isInferredClosure(request) ? c.inferred : c[by];
  return (
    <p className={`qclosed qclosed--${by}`} title={f.fullDateTime(at)}>
      <span>{text}</span><span className="muted"> · {f.relativeTime(at, now)}</span>
    </p>
  );
}

/** A link to the board conversation of the asker; for a task-only subagent, the conversation that holds it, labelled as such. */
export function ConversationLink({ asker }: { asker: AgentSession | null }) {
  const { t } = useI18n();
  const { snapshot, index } = useWorkspace();
  if (!asker) return null;
  const parent = isTaskOnly(asker) ? parentConversationOf(asker, snapshot?.sessions ?? [], index.sessions) : null;
  const parentLabel = parent ? t.attention.native.parentConversation(agentName(parent)) : '';
  return <>
    <Link to={paths.agents(asker.id)} className="btn btn--ghost btn--sm"><ArrowUpRight size={14} aria-hidden="true" />{t.attention.native.openConversation}</Link>
    {/* A long parent title is cut visually; the tooltip and accessible name keep it whole. */}
    {parent && <Link to={paths.agents(parent.id)} className="btn btn--ghost btn--sm qparent-link" title={`${parentLabel}\n${t.attention.native.parentTitle}`}>
      <CornerDownRight size={14} aria-hidden="true" /><span className="qparent-link__text">{parentLabel}</span>
    </Link>}
  </>;
}
