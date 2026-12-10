import { useEffect, useMemo, useState } from 'react';
import type { NightBlockItemView, NightBlockView } from '../../shared/night-block';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { PrivateGuard } from '../lib/privacy';
import { Link, paths } from '../router';
import { NightText } from './NightText';

/*
 * #467: Learn › « Révisions du soir ». Every block the Tutor wrote, newest night first, then its answers filed by
 * concept. A click on a concept lists that concept's evening answers across every night (`#soir=<topic>`).
 * Read only: an observer gets no answer text from the server (GET /api/night-block/history), and none is drawn here.
 */
const SECTION = 'soir';
/** `#soir` opens the section; `#soir=<topic>` opens it on one concept. Undefined: the address names something else. */
function hashFilter(): string | null | undefined {
  const hash = window.location.hash;
  if (hash === `#${SECTION}`) return null;
  if (!hash.startsWith(`#${SECTION}=`)) return undefined;
  try { return decodeURIComponent(hash.slice(SECTION.length + 2)) || null; } catch { return null; }
}

interface Group { key: string; topic: string | null; title: string; items: NightBlockItemView[] }
/** One block's items by concept, in the order the Tutor wrote them. An old item without a concept goes under « Sans concept ». */
function groups(block: NightBlockView, none: string): Group[] {
  const out = new Map<string, Group>();
  for (const item of block.items) {
    const topic = item.concept?.topic ?? null, key = topic ?? (item.concept ? `id:${item.concept.id}` : '');
    const group = out.get(key) ?? { key, topic, title: item.concept?.title ?? item.concept?.id ?? none, items: [] };
    group.items.push(item); out.set(key, group);
  }
  return [...out.values()];
}

export function NightLearn() {
  const { t } = useI18n();
  const P = t.apprendre.progres, N = P.night;
  const resource = useResource('apprendre:night-history', (_, signal) => api.nightHistory(signal));
  useVisibleInterval(resource.refresh, 60_000);
  const [filter, setFilter] = useState<string | null>(() => hashFilter() ?? null);
  const [asked, setAsked] = useState(() => hashFilter() !== undefined);
  // The address can change while the page stays (a « dernière réponse » link of Progress above): follow it.
  useEffect(() => {
    const read = () => { const next = hashFilter(); if (next === undefined) return; setFilter(next); setAsked(true); };
    window.addEventListener('hashchange', read); window.addEventListener('popstate', read); window.addEventListener('master-board:navigate', read);
    return () => { window.removeEventListener('hashchange', read); window.removeEventListener('popstate', read); window.removeEventListener('master-board:navigate', read); };
  }, []);
  // Asked for by the address (Today's « Voir dans Learn », a Progress link): brought into view once its content is drawn.
  useEffect(() => {
    if (!asked || !resource.data) return;
    setAsked(false);
    window.requestAnimationFrame(() => document.getElementById(SECTION)?.scrollIntoView({ block: 'start' }));
  }, [asked, resource.data]);
  const blocks = resource.data?.blocks ?? null;
  const shown = useMemo(() => (blocks ?? []).map(block => ({ block, groups: groups(block, N.noConcept).filter(group => filter === null || group.key === filter) }))
    .filter(entry => entry.groups.length > 0), [blocks, filter, N.noConcept]);
  const filterTitle = filter ? shown.flatMap(entry => entry.groups).find(group => group.key === filter)?.title ?? filter : null;
  const choose = (key: string | null) => {
    setFilter(key);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#${key ? `${SECTION}=${encodeURIComponent(key)}` : SECTION}`);
  };

  return (
    <section id={SECTION} className="psection night-learn" aria-labelledby="learn-night">
      <h2 id="learn-night" className="psection__title">{N.title}</h2>
      <p className="psection__intro">{N.intro}</p>
      {filter && <p className="night-learn__filtering" role="status">{N.filtering(filterTitle ?? filter)} · <button type="button" className="night-learn__all" onClick={() => choose(null)}>{N.showAll}</button></p>}
      {blocks === null
        ? <p className="pcard__missing" role="status">{resource.error ? N.unavailable : t.apprendre.loading}</p>
        : blocks.length === 0 ? <p className="pcard__missing">{N.empty}</p>
        : shown.map(({ block, groups: list }) => {
          const right = block.items.filter(item => item.answer?.result === 'correct').length;
          return (
            <article key={block.id} className="night-learn__night" aria-labelledby={`night-${block.id}`}>
              <h3 id={`night-${block.id}`} className="night-learn__day">{N.day(block.day)}<span> · {N.counts(block.answered, block.total, right)}</span></h3>
              {list.map(group => (
                <div key={group.key} className="night-learn__group">
                  <h4 className="night-learn__concept">
                    <button type="button" className="night-learn__filter night-learn__concept-name" aria-pressed={filter === group.key} title={N.filterTitle}
                      onClick={() => choose(filter === group.key ? null : group.key)}>{group.title}</button>
                    {group.topic && <Link to={paths.savoir(group.topic)} className="night-learn__open">{N.openConcept}</Link>}
                  </h4>
                  <ul className="night-learn__answers">
                    {group.items.map(item => answer(item, block))}
                  </ul>
                </div>
              ))}
            </article>
          );
        })}
    </section>
  );

  function answer(item: NightBlockItemView, block: NightBlockView) {
    const result = item.answer?.result ?? null;
    const given = item.answer?.given ?? null;
    const text = !given || 'skipped' in given ? null : 'choice' in given ? item.options?.find(option => option.id === given.choice)?.text ?? given.choice
      : 'value' in given ? String(given.value) : given.text;
    const key = item.key === null ? null : item.options?.find(option => option.id === item.key)?.text ?? item.key;
    return (
      <li key={item.id} className="night-learn__answer" data-result={result ?? 'none'}>
        <PrivateGuard fields={[item.ask, text, item.origin?.title]}>
          <span className={`night-learn__result night-learn__result--${result ?? 'none'}`}>
            {result ? P.nightResult[result] : block.state === 'open' ? N.open : N.notAnswered}
          </span>
          <div className="night-learn__body">
            <div className="night-learn__ask"><NightText text={item.ask} /></div>
            {(text || key) && <div className="night-learn__line">
              {text && <span className="night-learn__given">{N.given} <NightText text={text} plain /></span>}
              {text && key && ' · '}
              {key && <span>{N.key} <NightText text={key} plain /></span>}
            </div>}
            {item.explanation && <div className="night-learn__line"><NightText text={item.explanation} /></div>}
            {item.origin && <p className="night-learn__line night-learn__from">{N.from} {item.origin.ref ? <Link to={item.origin.ref}>{item.origin.title}</Link> : <span>{item.origin.title}</span>}</p>}
          </div>
        </PrivateGuard>
      </li>
    );
  }
}
