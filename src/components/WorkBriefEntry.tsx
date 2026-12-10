import { useState, type ReactNode } from 'react';
import { ArrowRight, History, Sparkles } from 'lucide-react';
import { api } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { earlierWorkEdition, hasRecall, hasText, isEditionRunning, orderedTopics, useWorkBrief, useWorkCatchUp, workEditionFor, workText } from '../lib/workBrief';

/**
 * One calm line on Today, beside the morning brief: where to pick up, or
 * honestly why there is no recall yet, with a 1-click Generate recall action
 * whenever today's edition is missing or failed (hidden in observer mode).
 */
export function WorkBriefEntry() {
  const resource = useWorkBrief(null, 120_000);
  useWorkCatchUp(resource.data, resource.reload);
  const { t, f, locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const [generating, setGenerating] = useState(false);
  const w = t.workBrief;
  const e = w.entry;
  const data = resource.data;

  let status: string;
  let text: ReactNode = null;
  let tone = '';
  let target = paths.workBrief();
  let canGenerate = false;

  if (!data) {
    status = resource.error ? e.unavailable : e.loading;
    tone = ' is-muted';
  } else {
    const edition = workEditionFor(data, data.today);
    if (hasRecall(edition)) {
      status = edition.sessions.length ? e.topics(edition.topics.length, edition.sessions.length) : e.quiet;
      const first = orderedTopics(edition).find(entry => entry.priority)?.topic ?? orderedTopics(edition)[0]?.topic;
      if (first && hasText(first.title)) {
        text = <>{e.pickUp} <span {...workText(first.title, locale)} /></>;
        target = paths.workBrief(null, first.id);
      } else if (hasText(edition.summary)) text = <span {...workText(edition.summary, locale)} />;
    } else {
      tone = ' is-muted';
      const runningNow = isEditionRunning(edition) || data.running;
      if (isEditionRunning(edition)) status = e.running;
      else if (edition) { status = e.failed; canGenerate = true; }
      else if (data.running) status = e.catchingUp;
      else if (!data.enabled) { status = e.paused; canGenerate = true; }
      else if (data.catchUpDue) { status = e.due; canGenerate = true; }
      else { status = e.pending; canGenerate = true; }
      const earlier = earlierWorkEdition(data, data.today);
      if (earlier) {
        const firstEarlier = orderedTopics(earlier)[0]?.topic;
        text = firstEarlier && hasText(firstEarlier.title)
          ? <>{e.lastGood(f.longDay(earlier.date))} · <span {...workText(firstEarlier.title, locale)} /></>
          : e.lastGood(f.longDay(earlier.date));
      }
      if (runningNow) canGenerate = false;
    }
  }

  async function handleGenerate(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (observer || generating) return;
    setGenerating(true);
    try {
      await api.workBriefRun(requestId(), 'manual');
      resource.reload();
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Link to={target} className={`brief-entry brief-entry--work${tone}`}>
      <span className="brief-entry__mark" aria-hidden="true"><History size={16} /></span>
      <span className="brief-entry__body">
        <span className="brief-entry__head">
          <span className="brief-entry__label">{e.label}</span>
          <span className="brief-entry__status">{status}</span>
        </span>
        {text && <span className="brief-entry__text">{text}</span>}
      </span>
      {!observer && canGenerate ? (
        <button
          type="button"
          className="today-cmd__action"
          disabled={generating}
          onClick={(ev) => void handleGenerate(ev)}
        >
          <Sparkles size={13} aria-hidden="true" />
          {generating ? (fr ? 'En cours…' : 'Running…') : fr ? 'Générer' : 'Generate recall'}
        </button>
      ) : null}
      <span className="brief-entry__go">{e.open}<ArrowRight size={14} aria-hidden="true" /></span>
    </Link>
  );
}
