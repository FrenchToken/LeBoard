import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { type ProfileResponse } from '../../shared/profile';
import { api } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval, type Resource } from '../lib/hooks';
import { usePrivateDisplay } from '../lib/privacy';
import { isObserver } from '../lib/uiTelemetry';
import { useCreatorName } from './CatalogueRow';
import '../styles/profile-principles.css';

/*
 * #460 « Tes principes »: a compact band, first on Learn. Each principle of the user's profile document (`user-profile`, one
 * level-2 section each) is one big title line, side by side when the column has room, stacked when it has not. Its
 * first sentence shows on hover or focus, over the page (nothing moves), and in the document « Lire le profil » opens.
 * The band reads the document through `/api/profile`, so editing the document changes it; nothing is copied here.
 * #292: the band stays under ~130 px at 1440 × 900, so Goal, NOW and Waiting for you keep the first screen. A state
 * with no principle (missing document, failed read) takes no room here: Learn's header says it (`ProfileNotice`).
 */

const REFRESH_MS = 60_000;

/** One read of the profile for Learn: the band and the header notice share it. */
export function useProfile(): Resource<ProfileResponse> {
  const resource = useResource('apprendre:profile', (_, signal) => api.profile(signal));
  useVisibleInterval(resource.refresh, REFRESH_MS);
  return resource;
}

/** The band. Nothing while the profile is read, when it is missing, or when it could not be read. */
export function ProfilePrinciples({ resource }: { resource: Resource<ProfileResponse> }) {
  const { t } = useI18n();
  const O = t.apprendre.overview;
  const profile = usePrivateDisplay(resource.data?.profile ?? null);
  const nameOf = useCreatorName();
  const [busy, setBusy] = useState<string | null>(null);
  if (!profile) return null;
  // #566: he keeps an agent's proposal (or takes it back from agents). Never in observer mode; the text does not change.
  const keep = async (id: string, value: boolean) => {
    setBusy(id);
    try { await api.keepPrinciple(id, value); resource.refresh(); } catch { /* the band keeps its state; the next read shows the truth */ } finally { setBusy(null); }
  };
  const document = profile.path;
  return (
    <section className="prof" aria-labelledby="prof-heading">
      <header className="prof__head">
        <h2 className="prof__label" id="prof-heading">{O.principles}</h2>
        <Link to={document} className="prof__read">{O.principlesRead}<ArrowRight size={15} aria-hidden="true" /></Link>
      </header>
      <ol className="prof__list">
        {profile.principles.map(principle => (
          <li key={principle.id} className="prof__item">
            <span className="prof__line">
              <Link to={`${document}#${encodeURIComponent(principle.id)}`} className="prof__title"
                aria-describedby={principle.summary ? `prof-tip-${principle.id}` : undefined}>{principle.title}</Link>
              {/* An agent's proposal: shown, but sent to no agent until he keeps it or a main agent edits it. */}
              {principle.author === 'agent' && <span className="prof__proposed">{O.principlesProposed((principle.proposedBy && nameOf(principle.proposedBy)) || t.artifacts.native.someAgent)}</span>}
              {principle.author === 'agent' && !isObserver() && (
                <button type="button" className="prof__keep" disabled={busy === principle.id} onClick={() => void keep(principle.id, principle.validatedBy !== 'owner')}>
                  {principle.validatedBy === 'owner' ? O.principlesUnkeep : O.principlesKeep}
                </button>
              )}
            </span>
            {principle.summary && <span className="prof__tip" id={`prof-tip-${principle.id}`} role="tooltip">{principle.summary}</span>}
          </li>
        ))}
        {profile.more > 0 && <li className="prof__item prof__item--more"><Link to={document} className="prof__more">{O.principlesMore(profile.more)}</Link></li>}
      </ol>
    </section>
  );
}

/** Learn's header line when there is no principle to show: the document is missing, or it could not be read. */
export function ProfileNotice({ resource }: { resource: Resource<ProfileResponse> }) {
  const { t } = useI18n();
  const O = t.apprendre.overview;
  if (resource.data ? resource.data.profile : !resource.error) return null;
  return resource.data
    ? <p className="prof-notice" role="status">{O.principlesMissing}</p>
    : <p className="prof-notice" role="status">{O.principlesFailed}{' '}
      <button type="button" className="prof-notice__retry" onClick={resource.reload}>{O.principlesRetry}</button></p>;
}
