import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { isObserver } from '../lib/uiTelemetry';
import type { PageDetail } from '../../shared/pages';
import { useI18n } from '../i18n';
import type { StepState } from '../lib/pageSteps';
import { newSectionCount, type ReadMark } from '../lib/readSince';
export { sinceRead, type ReadMark } from '../lib/readSince';
import { useShortDay } from './CatalogueRow';
import '../styles/read-since.css';

 

/**
 * The version to compare with: the server keeps it until he catches up (`since`, server/page-store.ts), so a tab switch,
 * a reload or a return shows the same marks. It is read once per view, so catching up never removes them under him.
 */
export function useReadMark(page: PageDetail): ReadMark {
  const [mark] = useState<ReadMark>(() => ({ version: page.since?.version ?? null, at: page.since?.at ?? null }));
  return mark;
}

/**
 * #450: he reached the end of the page: a mark after the frame comes into view. Only once the frame has its page's
 * height (a frame still at its first height would end early) and after 1.5 s; never for an observer. The server then
 * drops `since`, so the next opening has nothing new.
 */
export function CaughtUp({ pageId, version, active }: { pageId: string; version: number; active: boolean }) {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current;
    if (!active || !element || isObserver() || typeof IntersectionObserver === 'undefined') return;
    const from = performance.now();
    let sent = false;
    const watch = new IntersectionObserver(entries => {
      if (sent || !entries.some(entry => entry.isIntersecting) || performance.now() - from < 1500) return;
      const frame = element.parentElement?.querySelector<HTMLIFrameElement>('iframe.pages-frame');
      if (!frame?.style.height) return;
      sent = true;
      void api.pageCaughtUp(pageId, version).catch(() => { sent = false; });
    });
    watch.observe(element);
    // A page shorter than the view: the end is in view from the start; look again once the frame has its height.
    const again = window.setInterval(() => { watch.unobserve(element); watch.observe(element); }, 2000);
    return () => { watch.disconnect(); window.clearInterval(again); };
  }, [pageId, version, active]);
  return <div ref={sentinel} className="page-caught-up" aria-hidden="true" data-caught-up="" />;
}

/** The page's words for a new section, with the day he read it. */
export function useNewSinceWords(mark: ReadMark) {
  const { t } = useI18n();
  const short = useShortDay();
  const day = mark.at ? short(mark.at) || null : null;
  return { fresh: t.pages.newSince(day), line: (n: number) => t.pages.newSections(n, day), resume: t.pages.resume };
}

/** « 2 sections nouvelles depuis ta lecture du 16 nov. · Reprendre ici ». Nothing when nothing is new. */
export function ResumeLine({ steps, mark, onResume }: { steps: StepState[]; mark: ReadMark; onResume: (id: string) => void }) {
  const words = useNewSinceWords(mark);
  if (!steps.length) return null;
  return (
    <p className="page-resume" data-resume="">
      <span className="page-resume__what">{words.line(newSectionCount(steps))}</span>
      <button type="button" className="page-resume__go" onClick={() => onResume(steps[0].id)}>{words.resume}<span aria-hidden="true"> ↓</span></button>
    </p>
  );
}
