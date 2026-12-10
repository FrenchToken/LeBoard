import type { DeliveryIncident } from '../../shared/attention';
import { isCareerText } from '../../shared/private-text';
import type { Format, Messages } from '../i18n';
import { providerName } from '../lib/sessions';

/** Why a question was not delivered, in plain words. */
export function incidentText(cause: DeliveryIncident['cause'], labels: Messages['plan']['incident']) {
  return cause === 'UNCONFIRMED_CALLER' ? labels.unconfirmed : cause === 'MANAGED_RUN_CAPABILITY_REQUIRED' ? labels.managedRun : labels.expired;
}

/** Unverified questions have no answer control. Show their cause without exposing private titles. */
export function UndeliveredQuestions({ incidents, t, f, now }: { incidents: DeliveryIncident[]; t: Messages; f: Format; now: number }) {
  const labels = t.plan.incident;
  return <ul className="qrows" aria-label={t.attention.inbox.tabs.undelivered}>
    {incidents.map(incident => (
      <li key={incident.id} className="qrow" data-delivery-incident={incident.id}>
        <span className="qrow__dot qrow__dot--refused" aria-hidden="true" />
        <div className="qrow__main">
          <strong>{isCareerText(incident.title) ? t.today.v2.privateQuestions(1) : incident.title || labels.untitled}</strong>
          <p>{incidentText(incident.cause, labels)}</p>
          <div className="qrow__meta"><span>{providerName(incident.provider, t)}</span><span>{labels.tries(incident.attempts)}</span>
            <time dateTime={incident.lastAt}>{f.relativeTime(incident.lastAt, now)}</time></div>
        </div>
      </li>
    ))}
  </ul>;
}
