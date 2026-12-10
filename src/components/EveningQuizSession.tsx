import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CirclePlay,
  Clock,
  ExternalLink,
  Flame,
  GitCommitHorizontal,
  HelpCircle,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  EVENING_BLOCK_TOTAL_MINUTES,
  EVENING_STAGES,
  type EveningAnswerResponse,
  type EveningBlockTodayResponse,
  type EveningMasteryRating,
  type EveningQuestionView,
  type EveningSourceKind,
  type EveningYoutubeLogResponse,
} from '../../shared/evening-block';
import { useI18n } from '../i18n';
import { safeExternal } from '../lib/artifacts';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { isObserver } from '../lib/uiTelemetry';
import { Link } from '../router';
import '../styles/evening-quiz.css';

const SESSION_SECONDS = EVENING_BLOCK_TOTAL_MINUTES * 60;

async function eveningFetch<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  if (method !== 'GET' && isObserver()) {
    throw new Error('Observer mode is read-only.');
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Master-Board-Action'] = 'local';
  }
  const response = await fetch(path, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(options.body ?? {}),
    signal: options.signal,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const payload = (await response.json().catch(() => null)) as ({ error?: string } & T) | null;
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status}).`);
  }
  if (!payload) {
    throw new Error('Empty response from server.');
  }
  return payload as T;
}

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface Copy {
  eyebrow: string;
  title: string;
  observerNote: string;
  streak: (days: number) => string;
  carryover: (n: number) => string;
  signals: Record<EveningSourceKind, string>;
  startSession: string;
  continueSession: (done: number, total: number) => string;
  reviewSession: string;
  generateNow: string;
  regenerate: string;
  generating: string;
  youtubePlaceholder: string;
  youtubeAdd: string;
  youtubeAdded: (title: string) => string;
  loading: string;
  readyPrompt: (time: string) => string;
  progress: (done: number, total: number) => string;
  pause: string;
  resume: string;
  resetTimer: string;
  closeSession: string;
  questionOf: (current: number, total: number) => string;
  estMinutes: (mins: number) => string;
  showHint: string;
  hideHint: string;
  answerPlaceholder: string;
  checkAnswer: string;
  checking: string;
  askTutor: string;
  previous: string;
  next: string;
  modelAnswer: string;
  rubricTitle: string;
  coverage: (pct: number) => string;
  ratePrompt: string;
  solid: string;
  shaky: string;
  missed: string;
  scheduledNext: (date: string) => string;
  completeTitle: string;
  scoreLabel: string;
  solidLabel: string;
  shakyLabel: string;
  missedLabel: string;
  tomorrowCarryover: string;
  reviewQuestions: string;
}

const COPY_EN: Copy = {
  eyebrow: 'Daily 30-min structured recall',
  title: "Tonight's 30-Minute Block",
  observerNote: 'Owner-only 30-minute evening quiz combining YouTube watches, agent conversations, commits/tickets, and readings.',
  streak: d => `${d}-day streak`,
  carryover: n => `${n} review carry-over${n === 1 ? '' : 's'}`,
  signals: {
    youtube: 'YouTube',
    chat: 'Agent Chat',
    work: 'Work',
    reading: 'Reading',
    review: 'Spaced Review',
  },
  startSession: 'Start 30-min session',
  continueSession: (d, t) => `Continue (${d}/${t})`,
  reviewSession: 'Review completed block',
  generateNow: 'Generate now',
  regenerate: 'Refresh block',
  generating: 'Building 12-question block…',
  youtubePlaceholder: 'Paste a YouTube watch URL (youtube.com/watch?v=… or youtu.be/…)',
  youtubeAdd: 'Log YouTube',
  youtubeAdded: title => `Logged for tonight's quiz: ${title}`,
  loading: 'Loading tonight’s signals…',
  readyPrompt: time => `Auto-generates at ${time} local time, or click Generate now.`,
  progress: (d, t) => `${d} of ${t} rated`,
  pause: 'Pause',
  resume: 'Resume',
  resetTimer: 'Reset',
  closeSession: 'Minimize',
  questionOf: (c, t) => `Question ${c} / ${t}`,
  estMinutes: m => `${m} min`,
  showHint: 'Show hint',
  hideHint: 'Hide hint',
  answerPlaceholder: 'Write your answer from memory before checking the rubric… (Cmd/Ctrl + Enter to check)',
  checkAnswer: 'Check answer',
  checking: 'Checking…',
  askTutor: 'Ask Tutor / Quote in chat',
  previous: 'Previous',
  next: 'Next',
  modelAnswer: 'Reference answer',
  rubricTitle: 'Rubric points',
  coverage: pct => `Rubric match: ${pct}%`,
  ratePrompt: 'Rate your recall (schedules spaced repetition):',
  solid: 'Solid',
  shaky: 'Shaky',
  missed: 'Missed',
  scheduledNext: date => `Next review scheduled for ${date}`,
  completeTitle: '30-Minute Evening Block Complete',
  scoreLabel: 'Score',
  solidLabel: 'Solid',
  shakyLabel: 'Shaky',
  missedLabel: 'Missed',
  tomorrowCarryover: 'Tomorrow carry-over',
  reviewQuestions: 'Review answers',
};

const COPY_FR: Copy = {
  eyebrow: 'Rappel structuré · 30 min par soir',
  title: 'Bloc du soir · 30 minutes',
  observerNote: 'Bloc de quiz du soir réservé au propriétaire (vidéos YouTube, discussions agents, travail et lectures).',
  streak: d => `${d} j de suite`,
  carryover: n => `${n} reprise${n > 1 ? 's' : ''} due${n > 1 ? 's' : ''}`,
  signals: {
    youtube: 'YouTube',
    chat: 'Agent Chat',
    work: 'Travail',
    reading: 'Lecture',
    review: 'Reprise espacée',
  },
  startSession: 'Lancer la session (30 min)',
  continueSession: (d, t) => `Continuer (${d}/${t})`,
  reviewSession: 'Revoir le bloc terminé',
  generateNow: 'Générer maintenant',
  regenerate: 'Régénérer',
  generating: 'Préparation des 12 questions…',
  youtubePlaceholder: 'Coller une URL YouTube (youtube.com/watch?v=… ou youtu.be/…)',
  youtubeAdd: 'Ajouter YouTube',
  youtubeAdded: title => `Ajoutée pour le quiz de ce soir : ${title}`,
  loading: 'Chargement des signaux du jour…',
  readyPrompt: time => `Génération automatique à ${time}, ou cliquez sur Générer maintenant.`,
  progress: (d, t) => `${d} sur ${t} évaluées`,
  pause: 'Pause',
  resume: 'Reprendre',
  resetTimer: 'Réinitialiser',
  closeSession: 'Réduire',
  questionOf: (c, t) => `Question ${c} / ${t}`,
  estMinutes: m => `${m} min`,
  showHint: 'Voir un indice',
  hideHint: 'Masquer l’indice',
  answerPlaceholder: 'Rédigez votre réponse de mémoire avant de vérifier la grille… (Cmd/Ctrl + Entrée)',
  checkAnswer: 'Vérifier la réponse',
  checking: 'Vérification…',
  askTutor: 'Demander au Tuteur / Citer',
  previous: 'Précédente',
  next: 'Suivante',
  modelAnswer: 'Réponse de référence',
  rubricTitle: 'Points clés de la grille',
  coverage: pct => `Couverture grille : ${pct}%`,
  ratePrompt: 'Évaluez votre maîtrise (planifie la répétition espacée) :',
  solid: 'Solide',
  shaky: 'Fragile',
  missed: 'Raté',
  scheduledNext: date => `Prochaine révision planifiée le ${date}`,
  completeTitle: 'Bloc du soir de 30 minutes terminé',
  scoreLabel: 'Score',
  solidLabel: 'Solide',
  shakyLabel: 'Fragile',
  missedLabel: 'Raté',
  tomorrowCarryover: 'À reprendre demain',
  reviewQuestions: 'Revoir les questions',
};

function SourceIcon({ kind }: { kind: EveningSourceKind }) {
  if (kind === 'youtube') return <CirclePlay size={13} aria-hidden="true" />;
  if (kind === 'chat') return <MessageSquare size={13} aria-hidden="true" />;
  if (kind === 'work') return <GitCommitHorizontal size={13} aria-hidden="true" />;
  if (kind === 'review') return <RotateCcw size={13} aria-hidden="true" />;
  return <BookOpen size={13} aria-hidden="true" />;
}

export function EveningQuizSession({ initialOpen = false }: { initialOpen?: boolean }) {
  const { locale } = useI18n();
  const copy = locale === 'fr' ? COPY_FR : COPY_EN;
  const observer = isObserver();

  const [todayData, setTodayData] = useState<EveningBlockTodayResponse | null>(null);
  const [loading, setLoading] = useState(!observer);
  const [busyGenerate, setBusyGenerate] = useState(false);
  const [busyAnswer, setBusyAnswer] = useState(false);
  const [busyYoutube, setBusyYoutube] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'info' | 'ok' | 'error'; text: string } | null>(null);

  const [sessionOpen, setSessionOpen] = useState(initialOpen && !observer);
  const [showCompleteSummary, setShowCompleteSummary] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [hintOpen, setHintOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  // 30-minute countdown timer
  const [remainingSec, setRemainingSec] = useState(SESSION_SECONDS);
  const [timerRunning, setTimerRunning] = useState(false);

  // Quick YouTube URL logger
  const [youtubeUrl, setYoutubeUrl] = useState('');

  const loadToday = useCallback(async (signal?: AbortSignal) => {
    if (observer) return;
    setLoading(true);
    try {
      const data = await eveningFetch<EveningBlockTodayResponse>('/api/evening-block/today', { signal });
      setTodayData(data);
      if (data.block) {
        const firstUnrated = data.block.questions.findIndex(q => q.rating === null);
        setActiveIndex(firstUnrated >= 0 ? firstUnrated : 0);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Unable to load evening block.',
      });
    } finally {
      setLoading(false);
    }
  }, [observer]);

  useEffect(() => {
    if (observer) return;
    const controller = new AbortController();
    void loadToday(controller.signal);
    return () => controller.abort();
  }, [loadToday, observer]);

  useEffect(() => {
    if (initialOpen && !observer) {
      setSessionOpen(true);
    }
  }, [initialOpen, observer]);

  // Countdown tick while active
  useEffect(() => {
    if (!sessionOpen || !timerRunning) return;
    const id = window.setInterval(() => {
      setRemainingSec(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionOpen, timerRunning]);

  const block = todayData?.block ?? null;
  const counts = block?.counts ?? todayData?.previewCounts ?? { youtube: 0, chat: 0, work: 0, reading: 0, review: 0 };
  const questions = block?.questions ?? [];
  const currentQuestion: EveningQuestionView | null = questions[activeIndex] ?? null;

  const currentAnswerText = useMemo(() => {
    if (!currentQuestion) return '';
    if (Object.prototype.hasOwnProperty.call(drafts, currentQuestion.id)) {
      return drafts[currentQuestion.id];
    }
    return currentQuestion.userAnswer ?? '';
  }, [currentQuestion, drafts]);

  const handleGenerate = async (force = false, autoOpen = false) => {
    if (observer || busyGenerate) return;
    setBusyGenerate(true);
    setStatusMessage({ kind: 'info', text: copy.generating });
    try {
      const data = await eveningFetch<EveningBlockTodayResponse>('/api/evening-block/generate', {
        method: 'POST',
        body: { force },
      });
      setTodayData(data);
      setActiveIndex(0);
      setHintOpen(false);
      setShowCompleteSummary(false);
      setStatusMessage(null);
      if (autoOpen) {
        setSessionOpen(true);
        setTimerRunning(true);
      }
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Failed to generate evening block.',
      });
    } finally {
      setBusyGenerate(false);
    }
  };

  const handleStartSession = async () => {
    if (observer) return;
    if (!block) {
      await handleGenerate(false, true);
      return;
    }
    const firstUnrated = block.questions.findIndex(q => q.rating === null);
    setActiveIndex(firstUnrated >= 0 ? firstUnrated : 0);
    setShowCompleteSummary(block.status === 'completed');
    setSessionOpen(true);
    if (block.status !== 'completed') {
      setTimerRunning(true);
    }
  };

  const handleAddYoutube = async (event: FormEvent) => {
    event.preventDefault();
    if (observer || busyYoutube) return;
    const url = youtubeUrl.trim();
    if (!url) return;
    setBusyYoutube(true);
    setStatusMessage(null);
    try {
      const res = await eveningFetch<EveningYoutubeLogResponse>('/api/evening-block/youtube', {
        method: 'POST',
        body: { url },
      });
      setYoutubeUrl('');
      setTodayData(prev => prev ? {
        ...prev,
        recentYoutube: res.recentYoutube,
        previewCounts: {
          ...prev.previewCounts,
          youtube: Math.max(prev.previewCounts.youtube, res.recentYoutube.length),
        },
      } : prev);
      setStatusMessage({ kind: 'ok', text: copy.youtubeAdded(res.item.title) });
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Invalid YouTube URL.',
      });
    } finally {
      setBusyYoutube(false);
    }
  };

  const submitAnswer = async (opts: { rating?: EveningMasteryRating; revealOnly?: boolean }) => {
    if (observer || !block || !currentQuestion || busyAnswer) return;
    setBusyAnswer(true);
    setStatusMessage(null);
    try {
      const res = await eveningFetch<EveningAnswerResponse>(
        `/api/evening-block/${encodeURIComponent(block.date)}/answer`,
        {
          method: 'POST',
          body: {
            questionId: currentQuestion.id,
            answer: currentAnswerText,
            ...(opts.rating ? { rating: opts.rating } : {}),
            ...(opts.revealOnly ? { revealOnly: true } : {}),
          },
        },
      );
      setTodayData(prev => prev ? {
        ...prev,
        streakDays: res.streakDays,
        block: res.block,
      } : prev);

      if (opts.rating) {
        if (res.block.status === 'completed') {
          setTimerRunning(false);
          setShowCompleteSummary(true);
        } else {
          // Advance smoothly to the next unrated question after rating.
          const nextUnrated = res.block.questions.findIndex((q, idx) => idx > activeIndex && q.rating === null);
          const fallbackUnrated = res.block.questions.findIndex(q => q.rating === null);
          if (nextUnrated >= 0) {
            setActiveIndex(nextUnrated);
            setHintOpen(false);
          } else if (fallbackUnrated >= 0 && fallbackUnrated !== activeIndex) {
            setActiveIndex(fallbackUnrated);
            setHintOpen(false);
          }
        }
      }
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Failed to save answer.',
      });
    } finally {
      setBusyAnswer(false);
    }
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void submitAnswer({ revealOnly: true });
    }
  };

  const handleAskTutor = () => {
    if (observer || !block || !currentQuestion) return;
    const stageMeta = EVENING_STAGES[currentQuestion.stage - 1];
    const parts = [
      `Evening Quiz (${block.date} · Stage ${currentQuestion.stage}: ${stageMeta.title})`,
      `Source [${copy.signals[currentQuestion.sourceKind]}]: ${currentQuestion.sourceTitle}`,
      `Question: ${currentQuestion.prompt}`,
      currentAnswerText.trim() ? `My answer: ${currentAnswerText.trim()}` : null,
      currentQuestion.revealed && currentQuestion.modelAnswer ? `Reference: ${currentQuestion.modelAnswer}` : null,
    ].filter(Boolean);
    const excerpt = parts.join('\n\n');
    talkToAgentWithContext(
      {
        id: `evening-quiz:${block.date}:${currentQuestion.id}`,
        kind: 'selection',
        label: `Evening Quiz Q${currentQuestion.index + 1}: ${currentQuestion.sourceTitle.slice(0, 40)}`,
        path: '/apprendre/progres#evening-quiz',
        sourceLabel: copy.title,
        excerpt,
        summary: currentQuestion.prompt,
      },
      { draft: locale === 'fr' ? 'Peux-tu m’aider à approfondir cette question du bloc du soir ?' : 'Can you help me unpack and test my understanding of this evening quiz question?' },
    );
  };

  const jumpToQuestion = (idx: number) => {
    if (idx < 0 || idx >= questions.length) return;
    setActiveIndex(idx);
    setHintOpen(false);
    setShowCompleteSummary(false);
  };

  // Observer mode: strictly static read-only card, zero writes or private GET reads.
  if (observer) {
    return (
      <section id="evening-quiz" className="eq-card" aria-labelledby="eq-heading">
        <div className="eq-card__head">
          <div className="eq-card__title-group">
            <p className="eq-card__eyebrow">
              <Clock size={14} aria-hidden="true" />
              <span>{copy.eyebrow}</span>
            </p>
            <h2 id="eq-heading" className="eq-card__title">{copy.title}</h2>
          </div>
        </div>
        <p className="eq-status-line">{copy.observerNote}</p>
      </section>
    );
  }

  const answeredCount = block?.answeredCount ?? 0;
  const totalQuestions = block?.totalQuestions ?? 12;
  const progressPct = totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0;

  return (
    <section id="evening-quiz" className="eq-card" aria-labelledby="eq-heading">
      <div className="eq-card__head">
        <div className="eq-card__title-group">
          <p className="eq-card__eyebrow">
            <Clock size={14} aria-hidden="true" />
            <span>{copy.eyebrow}{todayData?.today ? ` · ${todayData.today}` : ''}</span>
            {(todayData?.streakDays ?? 0) > 0 && (
              <span className="eq-streak">
                <Flame size={13} aria-hidden="true" />
                {copy.streak(todayData!.streakDays)}
              </span>
            )}
            {(todayData?.pendingCarryoverCount ?? 0) > 0 && (
              <span className="eq-carryover-pill">
                <RotateCcw size={12} aria-hidden="true" />
                {copy.carryover(todayData!.pendingCarryoverCount)}
              </span>
            )}
          </p>
          <h2 id="eq-heading" className="eq-card__title">{copy.title}</h2>
        </div>

        <div className="eq-card__actions">
          <button
            type="button"
            className="eq-btn eq-btn--primary"
            disabled={busyGenerate || loading}
            onClick={() => void handleStartSession()}
          >
            <Play size={14} aria-hidden="true" />
            {block
              ? block.status === 'completed'
                ? copy.reviewSession
                : answeredCount > 0
                  ? copy.continueSession(answeredCount, totalQuestions)
                  : copy.startSession
              : copy.startSession}
          </button>
          <button
            type="button"
            className="eq-btn"
            disabled={busyGenerate || loading}
            onClick={() => void handleGenerate(Boolean(block), false)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {block ? copy.regenerate : copy.generateNow}
          </button>
        </div>
      </div>

      {/* 4 harvested signal counts */}
      <ul className="eq-signals" aria-label="Harvested daily signals">
        <li className="eq-signal-chip eq-signal-chip--youtube">
          <CirclePlay size={14} aria-hidden="true" />
          <b>{counts.youtube}</b> {copy.signals.youtube}
        </li>
        <li className="eq-signal-chip eq-signal-chip--chat">
          <MessageSquare size={14} aria-hidden="true" />
          <b>{counts.chat}</b> {copy.signals.chat}
        </li>
        <li className="eq-signal-chip eq-signal-chip--work">
          <GitCommitHorizontal size={14} aria-hidden="true" />
          <b>{counts.work}</b> {copy.signals.work}
        </li>
        <li className="eq-signal-chip eq-signal-chip--reading">
          <BookOpen size={14} aria-hidden="true" />
          <b>{counts.reading}</b> {copy.signals.reading}
        </li>
        {counts.review > 0 && (
          <li className="eq-signal-chip eq-signal-chip--review">
            <RotateCcw size={14} aria-hidden="true" />
            <b>{counts.review}</b> {copy.signals.review}
          </li>
        )}
      </ul>

      {block && (
        <div className="eq-progress-strip">
          <span>{copy.progress(answeredCount, totalQuestions)}</span>
          <span className="eq-progress-track" aria-hidden="true">
            <span className="eq-progress-fill" style={{ width: `${progressPct}%` }} />
          </span>
          {block.summary.scorePercent !== null && <b>{block.summary.scorePercent}%</b>}
        </div>
      )}

      {/* Quick + Paste YouTube URL bar */}
      <form className="eq-yt-bar" onSubmit={e => void handleAddYoutube(e)}>
        <input
          type="url"
          className="eq-yt-bar__input"
          value={youtubeUrl}
          onChange={e => setYoutubeUrl(e.target.value)}
          placeholder={copy.youtubePlaceholder}
          aria-label={copy.youtubeAdd}
        />
        <button type="submit" className="eq-btn eq-btn--sm" disabled={busyYoutube || !youtubeUrl.trim()}>
          <Plus size={14} aria-hidden="true" />
          {copy.youtubeAdd}
        </button>
        {(todayData?.recentYoutube.length ?? 0) > 0 && (
          <div className="eq-yt-bar__recent">
            {todayData!.recentYoutube.slice(0, 4).map(item => (
              <a
                key={item.videoId}
                href={safeExternal(item.url) ?? undefined}
                target="_blank"
                rel="noreferrer noopener"
                className="eq-yt-chip"
                title={item.title}
              >
                <CirclePlay size={12} aria-hidden="true" />
                <span>{item.title}</span>
              </a>
            ))}
          </div>
        )}
      </form>

      <p
        className={`eq-status-line${statusMessage ? ` eq-status-line--${statusMessage.kind}` : ''}`}
        role="status"
        aria-live="polite"
      >
        {statusMessage?.text
          ?? (loading
            ? copy.loading
            : !block && todayData
              ? copy.readyPrompt(todayData.scheduledTime)
              : '')}
      </p>

      {/* Interactive 30-Minute Quiz Player */}
      {sessionOpen && block && (
        <div className="eq-session" role="region" aria-label={copy.title}>
          <div className="eq-topbar">
            <div className={`eq-timer${remainingSec === 0 ? ' is-done' : remainingSec <= 300 ? ' is-low' : ''}`}>
              <Clock size={17} aria-hidden="true" />
              <span>{formatClock(remainingSec)}</span>
            </div>
            <div className="eq-topbar__controls">
              <button
                type="button"
                className="eq-btn eq-btn--sm"
                onClick={() => setTimerRunning(r => !r)}
              >
                {timerRunning ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                {timerRunning ? copy.pause : copy.resume}
              </button>
              <button
                type="button"
                className="eq-btn eq-btn--sm eq-btn--ghost"
                onClick={() => { setRemainingSec(SESSION_SECONDS); setTimerRunning(false); }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {copy.resetTimer}
              </button>
              <span className="eq-qcard__time">{copy.questionOf(activeIndex + 1, totalQuestions)}</span>
              <button
                type="button"
                className="eq-btn eq-btn--sm eq-btn--ghost"
                onClick={() => { setTimerRunning(false); setSessionOpen(false); }}
              >
                <X size={14} aria-hidden="true" />
                {copy.closeSession}
              </button>
            </div>
          </div>

          {/* 4-Stage Stepper */}
          <div className="eq-stage-bar" role="tablist" aria-label="Quiz stages">
            {EVENING_STAGES.map(stageSpec => {
              const stageQuestions = questions.filter(q => q.stage === stageSpec.stage);
              const isActiveStage = !showCompleteSummary && currentQuestion?.stage === stageSpec.stage;
              const firstIndexOfStage = stageQuestions[0]?.index ?? 0;
              return (
                <button
                  key={stageSpec.id}
                  type="button"
                  role="tab"
                  aria-selected={isActiveStage}
                  className={`eq-stage-pill${isActiveStage ? ' is-active' : ''}`}
                  onClick={() => jumpToQuestion(firstIndexOfStage)}
                >
                  <span className="eq-stage-pill__head">
                    <span>{stageSpec.stage}. {locale === 'fr' ? stageSpec.titleFr : stageSpec.title}</span>
                    <span className="eq-stage-pill__mins">{stageSpec.minutes}m</span>
                  </span>
                  <span className="eq-stage-dots">
                    {stageQuestions.map(q => (
                      <span
                        key={q.id}
                        className={`eq-dot${q.rating ? ` eq-dot--${q.rating}` : ''}${!showCompleteSummary && q.index === activeIndex ? ' is-current' : ''}`}
                        title={`Q${q.index + 1}${q.rating ? ` · ${q.rating}` : ''}`}
                      />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Completion Summary OR Focused Question Card */}
          {showCompleteSummary ? (
            <div className="eq-complete">
              <h3 className="eq-complete__title">
                <CheckCircle2 size={20} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 8 }} />
                {copy.completeTitle}
              </h3>
              <div className="eq-complete__stats">
                <div className="eq-stat">
                  <span className="eq-stat__value">{block.summary.scorePercent ?? 0}%</span>
                  <span className="eq-stat__label">{copy.scoreLabel}</span>
                </div>
                <div className="eq-stat">
                  <span className="eq-stat__value">{block.summary.solid}</span>
                  <span className="eq-stat__label">{copy.solidLabel}</span>
                </div>
                <div className="eq-stat">
                  <span className="eq-stat__value">{block.summary.shaky}</span>
                  <span className="eq-stat__label">{copy.shakyLabel}</span>
                </div>
                <div className="eq-stat">
                  <span className="eq-stat__value">{block.summary.missed}</span>
                  <span className="eq-stat__label">{copy.missedLabel}</span>
                </div>
                <div className="eq-stat">
                  <span className="eq-stat__value">{block.summary.tomorrowCarryover}</span>
                  <span className="eq-stat__label">{copy.tomorrowCarryover}</span>
                </div>
              </div>
              <div className="eq-card__actions">
                <button type="button" className="eq-btn" onClick={() => setShowCompleteSummary(false)}>
                  {copy.reviewQuestions}
                </button>
                <button type="button" className="eq-btn eq-btn--ghost" onClick={() => setSessionOpen(false)}>
                  {copy.closeSession}
                </button>
              </div>
            </div>
          ) : currentQuestion ? (
            <article className="eq-qcard" aria-labelledby={`eq-prompt-${currentQuestion.id}`}>
              <div className="eq-qcard__meta">
                <div className="eq-qcard__provenance">
                  <span className={`eq-source-badge eq-source-badge--${currentQuestion.sourceKind}`}>
                    <SourceIcon kind={currentQuestion.sourceKind} />
                    {copy.signals[currentQuestion.sourceKind]}
                  </span>
                  {currentQuestion.sourceUrl ? (
                    currentQuestion.sourceUrl.startsWith('/') ? (
                      <Link to={currentQuestion.sourceUrl} className="eq-source-title" title={currentQuestion.sourceTitle}>
                        {currentQuestion.sourceTitle}
                      </Link>
                    ) : safeExternal(currentQuestion.sourceUrl) ? (
                      <a
                        href={safeExternal(currentQuestion.sourceUrl)!}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="eq-source-title"
                        title={currentQuestion.sourceTitle}
                      >
                        {currentQuestion.sourceTitle} <ExternalLink size={12} aria-hidden="true" style={{ verticalAlign: '-1px' }} />
                      </a>
                    ) : (
                      <span className="eq-source-title" title={currentQuestion.sourceTitle}>{currentQuestion.sourceTitle}</span>
                    )
                  ) : (
                    <span className="eq-source-title" title={currentQuestion.sourceTitle}>{currentQuestion.sourceTitle}</span>
                  )}
                </div>
                <span className="eq-qcard__time">{copy.estMinutes(currentQuestion.estimatedMinutes)}</span>
              </div>

              <h3 id={`eq-prompt-${currentQuestion.id}`} className="eq-qcard__prompt">
                {currentQuestion.prompt}
              </h3>

              {hintOpen && <div className="eq-hint-box">{currentQuestion.hint}</div>}

              <textarea
                className="eq-composer"
                value={currentAnswerText}
                onChange={e => setDrafts(prev => ({ ...prev, [currentQuestion.id]: e.target.value }))}
                onKeyDown={handleComposerKeyDown}
                placeholder={copy.answerPlaceholder}
                rows={4}
              />

              <div className="eq-qcard__footer">
                <div className="eq-qcard__left-actions">
                  <button
                    type="button"
                    className="eq-btn eq-btn--primary"
                    disabled={busyAnswer}
                    onClick={() => void submitAnswer({ revealOnly: true })}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    {busyAnswer ? copy.checking : copy.checkAnswer}
                  </button>
                  <button
                    type="button"
                    className="eq-btn eq-btn--sm"
                    onClick={() => setHintOpen(open => !open)}
                  >
                    <HelpCircle size={14} aria-hidden="true" />
                    {hintOpen ? copy.hideHint : copy.showHint}
                  </button>
                  <button
                    type="button"
                    className="eq-btn eq-btn--sm eq-btn--ghost"
                    onClick={handleAskTutor}
                  >
                    <MessageSquare size={14} aria-hidden="true" />
                    {copy.askTutor}
                  </button>
                </div>

                <div className="eq-qcard__nav">
                  <button
                    type="button"
                    className="eq-btn eq-btn--sm"
                    disabled={activeIndex === 0}
                    onClick={() => jumpToQuestion(activeIndex - 1)}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                    {copy.previous}
                  </button>
                  <button
                    type="button"
                    className="eq-btn eq-btn--sm"
                    disabled={activeIndex >= questions.length - 1}
                    onClick={() => jumpToQuestion(activeIndex + 1)}
                  >
                    {copy.next}
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {currentQuestion.revealed && (
                <div className="eq-reveal">
                  <div className="eq-reveal__head">
                    <h4 className="eq-reveal__label">{copy.modelAnswer}</h4>
                    {currentQuestion.rubricCoverage !== null && (
                      <span className="eq-coverage">{copy.coverage(currentQuestion.rubricCoverage)}</span>
                    )}
                  </div>
                  {currentQuestion.modelAnswer && (
                    <p className="eq-reveal__answer">{currentQuestion.modelAnswer}</p>
                  )}
                  {currentQuestion.autoFeedback && (
                    <p className="eq-reveal__feedback">{currentQuestion.autoFeedback}</p>
                  )}
                  {currentQuestion.rubricPoints.length > 0 && (
                    <>
                      <h4 className="eq-reveal__label">{copy.rubricTitle}</h4>
                      <ul className="eq-rubric-list">
                        {currentQuestion.rubricPoints.map(point => (
                          <li key={point}>{point}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  <div className="eq-mastery-bar">
                    <span className="eq-mastery-bar__label">{copy.ratePrompt}</span>
                    <div className="eq-mastery-buttons">
                      {(['solid', 'shaky', 'missed'] as const).map(rating => (
                        <button
                          key={rating}
                          type="button"
                          disabled={busyAnswer}
                          className={`eq-rate-btn eq-rate-btn--${rating}${currentQuestion.rating === rating ? ' is-selected' : ''}`}
                          onClick={() => void submitAnswer({ rating })}
                        >
                          {rating === 'solid' ? copy.solid : rating === 'shaky' ? copy.shaky : copy.missed}
                        </button>
                      ))}
                    </div>
                  </div>
                  {currentQuestion.nextReviewDate && (
                    <p className="eq-status-line">{copy.scheduledNext(currentQuestion.nextReviewDate)}</p>
                  )}
                </div>
              )}
            </article>
          ) : null}
        </div>
      )}
    </section>
  );
}
