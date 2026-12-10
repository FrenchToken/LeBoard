import { useState } from 'react';
import type { UiActor } from '../../shared/ui-usage';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { Link } from '../router';
import '../styles/feature-usage.css';

/* What Owner uses on the Board, from the local click and view record (shared/ui-usage.ts). */
export function FeatureUsage() {
  const { t } = useI18n();
  const [actor, setActor] = useState<UiActor>('owner');
  const report = useResource(`ui-usage:${actor}`, (_, signal) => api.uiUsage(7, actor, signal)).data;
  if (!report) return null;
  const max = Math.max(1, ...report.sections.map(s => s.ms));
  return (
    <section className="fusage" aria-label={t.uiUsage.title} data-track-area="What you use">
      <header className="fusage__head">
        <div>
          <h2 className="fusage__title">{t.uiUsage.title}</h2>
          <p className="fusage__sub">{t.uiUsage.subtitle(report.days, report.events)}</p>
        </div>
        <div className="fusage__actors" role="tablist">
          {(['owner', 'tester'] as const).map(a => (
            <button key={a} type="button" role="tab" aria-selected={actor === a} className={actor === a ? 'is-on' : ''} onClick={() => setActor(a)}>{t.uiUsage.actor[a]}</button>
          ))}
        </div>
      </header>
      {report.events === 0 ? <p className="fusage__none">{t.uiUsage.none}</p> : <>
        <h3 className="fusage__h">{t.uiUsage.sections}</h3>
        <ul className="fusage__bars">
          {report.sections.map(s => (
            <li key={s.section}>
              <span className="fusage__name">{s.section}</span>
              <span className="fusage__bar"><span style={{ width: `${Math.max(2, (s.ms / max) * 100)}%` }} /></span>
              <span className="fusage__num">{t.uiUsage.minutes(s.ms)} · {t.uiUsage.views(s.views)} · {t.uiUsage.clicks(s.clicks)}</span>
            </li>
          ))}
        </ul>
        {report.unused.length > 0 && <p className="fusage__unused"><span>{t.uiUsage.unused}:</span> {report.unused.join(', ')}</p>}
        {(report.controls.length > 0 || report.pages.length > 0) && <div className="fusage__cols">
          {report.controls.length > 0 && <div>
            <h3 className="fusage__h">{t.uiUsage.controls}</h3>
            <ol className="fusage__list">{report.controls.slice(0, 12).map(c => <li key={c.section + c.target}><span>{c.target}</span><b>{c.clicks}</b></li>)}</ol>
          </div>}
          {report.pages.length > 0 && <div>
            <h3 className="fusage__h">{t.uiUsage.pages}</h3>
            <ol className="fusage__list">{report.pages.slice(0, 12).map(p => <li key={p.route}><Link to={p.route}>{decodeURIComponent(p.route.replace('/artifacts/', ''))}</Link><b>{t.uiUsage.minutes(p.ms)}</b></li>)}</ol>
          </div>}
        </div>}
      </>}
    </section>
  );
}
