import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DEGREE_LABELS } from '../../shared/concept-degree';
import type { Assumes, ClaimKind } from '../../shared/concept-state';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';

/*
 * #497 phase 3: what a page or a native document assumes he knows. Folded by default: ONE quiet line, « Written for: A · Passed,
 * B · Passed with help, C · Seen +1 », with « · N above where you are » and « Adjust » only when an assumed degree is above his own.
 * « Adjust » unfolds in place one row per concept: written for, you are at, and a two-choice control (I know this | I do not know
 * this). A click writes a claim (never evidence: the degree does not change); a second click on the chosen choice clears it.
 * An observer sees the line, and the list without the control, only when a difference exists. Esc folds the list.
 */
const SHOWN = 3, NOTED_MS = 2000;
const short = (degree: number) => DEGREE_LABELS[degree].split(',')[0];

export function WrittenFor({ assumes, page = false }: { assumes: readonly Assumes[]; page?: boolean }) {
  const { t } = useI18n();
  const W = t.artifacts.writtenFor;
  const observer = isObserver();
  const key = assumes.map(item => item.concept).join(',');
  const read = useResource(`written-for:${key}`, (_key, signal) => api.conceptDegrees(assumes.map(item => item.concept), signal));
  const [open, setOpen] = useState(false);
  const [claims, setClaims] = useState<Record<string, ClaimKind | null>>({});
  const [noted, setNoted] = useState<Record<string, 'noted' | 'failed' | null>>({});
  const timers = useRef<Record<string, number>>({});
  useEffect(() => () => { Object.values(timers.current).forEach(window.clearTimeout); }, []);
  const cls = `wfor${page ? ' wfor--page' : ''}`;
  // The line keeps its height while the read loads, so the page below never moves when it arrives.
  if (!read.data) return <div className={`${cls} wfor--pending`} aria-hidden="true"><p className="wfor__line">&nbsp;</p></div>;
  const byId = new Map(read.data.concepts.map(item => [item.id, item]));
  const nameOf = (concept: string) => byId.get(concept)?.name ?? concept;
  const above = assumes.filter(item => { const info = byId.get(item.concept); return info?.known && item.degree > info.degree; }).length;
  const differs = (item: Assumes) => { const info = byId.get(item.concept); return info?.known === true && info.degree !== item.degree; };
  const canOpen = !observer || assumes.some(differs);
  const text = assumes.slice(0, SHOWN).map(item => `${nameOf(item.concept)} · ${short(item.degree)}`).join(', ') + (assumes.length > SHOWN ? ` ${W.more(assumes.length - SHOWN)}` : '');
  const flash = (concept: string, value: 'noted' | 'failed') => {
    setNoted(old => ({ ...old, [concept]: value }));
    window.clearTimeout(timers.current[concept]);
    timers.current[concept] = window.setTimeout(() => setNoted(old => ({ ...old, [concept]: null })), NOTED_MS);
  };
  const choose = (concept: string, current: ClaimKind | null, claim: ClaimKind) => {
    const next = current === claim ? null : claim;
    api.conceptClaim(concept, next).then(() => { setClaims(old => ({ ...old, [concept]: next })); flash(concept, 'noted'); }, () => flash(concept, 'failed'));
  };
  return (
    <div className={cls} onKeyDown={event => { if (event.key === 'Escape' && open) { setOpen(false); event.stopPropagation(); } }}>
      <p className="wfor__line">
        <span className="wfor__text" title={assumes.map(item => `${nameOf(item.concept)} · ${DEGREE_LABELS[item.degree]}`).join('\n')}>{W.label} {text}</span>{' '}
        {above > 0 && <><span className="wfor__above">· {W.above(above)}</span>{' '}</>}
        {canOpen && <button type="button" className="wfor__adjust" aria-expanded={open} onClick={() => setOpen(!open)}>
          {W.adjust}{open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button>}
      </p>
      {open && canOpen && (
        <ul className="wfor__list">
          {assumes.map(item => {
            const info = byId.get(item.concept), claim = claims[item.concept] !== undefined ? claims[item.concept] : info?.ownerClaim?.claim ?? null;
            return (
              <li key={item.concept} className="wfor__row" role="group" aria-label={W.claimGroup(nameOf(item.concept))}>
                <span className="wfor__name">{nameOf(item.concept)}</span>
                <span className="wfor__col">{W.writtenFor(DEGREE_LABELS[item.degree])}</span>
                <span className={`wfor__col${differs(item) ? ' is-diff' : ''}`}>{info?.known ? W.youAre(info.degreeName) : ''}</span>
                {!observer && <span className="wfor__act">
                  <span className="wfor__seg">
                    <button type="button" aria-pressed={claim === 'knows'} onClick={() => choose(item.concept, claim, 'knows')}>{W.knows}</button>
                    <button type="button" aria-pressed={claim === 'does-not-know'} onClick={() => choose(item.concept, claim, 'does-not-know')}>{W.doesNotKnow}</button>
                  </span>
                  <span className="wfor__noted" role="status">{noted[item.concept] === 'noted' ? W.noted : noted[item.concept] === 'failed' ? W.failed : ''}</span>
                </span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
