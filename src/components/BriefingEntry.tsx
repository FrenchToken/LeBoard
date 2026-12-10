import { useEffect, useState } from 'react';
import { ArrowRight, Flame, Newspaper } from 'lucide-react';
import type { IntelRadarSnapshot } from '../../shared/intel-radar';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { briefLead, earlierEdition, editionFor, isRunning, parisClock, storyMinutes, useBriefing, useCatchUp } from '../lib/briefing';
import '../styles/intel-radar.css';

/**
 * One calm line on Today: what the morning brief holds (plus any high-signal
 * breaking items currently surfaced by the Continuous Intelligence Radar),
 * or honestly why it holds nothing yet.
 */
export function BriefingEntry() {
  const resource = useBriefing(null, 120_000);
  useCatchUp(resource.data, resource.reload);
  const { t, f, locale } = useI18n();
  const b = t.briefing;
  const e = b.entry;
  const data = resource.data;
  const [radar, setRadar] = useState<Pick<IntelRadarSnapshot, 'breaking' | 'counts'> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/intel/radar?importance=breaking&limit=3', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(res => (res.ok ? res.json() : null))
      .then((snap: IntelRadarSnapshot | null) => {
        if (snap && Array.isArray(snap.breaking)) setRadar({ breaking: snap.breaking, counts: snap.counts });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  let status: string;
  let text: string | null = null;
  let tone = '';
  if (!data) {
    status = resource.error ? e.unavailable : e.loading;
    tone = ' is-muted';
  } else {
    const edition = editionFor(data, data.today);
    if (edition?.brief) {
      const stories = edition.brief.stories;
      status = stories.length ? e.today(b.stories(stories.length), b.minutes(storyMinutes(stories))) : e.quiet;
      // News only: an older opening that described coverage is never surfaced here.
      text = briefLead(edition.brief, locale);
    } else {
      tone = ' is-muted';
      if (isRunning(data, edition)) status = e.running;
      else if (edition) status = e.failed;
      else if (!data.preferences.enabled) status = e.paused;
      else if ((parisClock(data.now) ?? '') < data.schedule.collectionTime) status = e.due(data.schedule.targetTime);
      else status = e.none;
      const earlier = earlierEdition(data, data.today);
      if (earlier) text = e.lastGood(f.longDay(earlier.date));
    }
  }

  const breakingCount = radar?.counts.breaking ?? 0;
  const topBreaking = radar?.breaking[0] ?? null;
  if (!text && topBreaking) {
    text = `${topBreaking.sourceName}: ${topBreaking.title}`;
    tone = '';
  }

  return (
    <Link to={paths.briefing()} className={`brief-entry${tone}`}>
      <span className="brief-entry__mark" aria-hidden="true"><Newspaper size={16} /></span>
      <span className="brief-entry__body">
        <span className="brief-entry__head">
          <span className="brief-entry__label">{e.label}</span>
          <span className="brief-entry__status">{status}</span>
          {breakingCount > 0 && (
            <span className="brief-entry__radar-pill">
              <Flame size={11} aria-hidden="true" />
              {locale === 'fr' ? `${breakingCount} radar` : `${breakingCount} live radar`}
            </span>
          )}
        </span>
        {text && <span className="brief-entry__text">{text}</span>}
      </span>
      <span className="brief-entry__go">{e.open}<ArrowRight size={14} aria-hidden="true" /></span>
    </Link>
  );
}
