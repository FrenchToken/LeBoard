import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { changedRows, type CardDraw, type CardPreview as Preview, type CardScene } from '../../shared/question-preview';
import { buildBoardCanvasDoc } from '../../shared/board-canvas';
import { BoardCanvas, CanvasOptionContext, readBoardTokens } from './BoardCanvas';
import { isObserver } from '../lib/uiTelemetry';
import { useI18n } from '../i18n';
import { CardFigure, useReducedMotion } from './CardFigure';

const PICTURE_MAX = 1600;
/**
 * A picture shows; it goes nowhere. The frame is `inert`: no click and no key enters it, whatever the picture holds (Sol's
 * review found links rebuilt by SVG animation and by shadow templates). What could load or navigate is also removed before it is drawn.
 */
export function stillPicture(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,frame,object,embed,base,meta,link,form,input,button,audio,video,source,track,template,set,animate,animateTransform,animateMotion').forEach(node => node.remove());
  doc.querySelectorAll('*').forEach(node => {
    for (const { name } of [...node.attributes]) {
      if (/^on/i.test(name) || /^(?:xlink:)?href$/i.test(name) || /^(?:action|formaction|ping|srcset|target)$/i.test(name)) node.removeAttribute(name);
    }
  });
  return doc.head.innerHTML + doc.body.innerHTML;
}

/**
 * A picture from an agent, made for this question: no script runs and it reaches nothing. Scripts stay off because a
 * script can navigate its own frame, and no policy in the frame stops that request (Sol's review, 2/11). The classes are a
 * small kit in the Board's colours, so a quick picture still looks right. For a slider, an agent publishes an Artifacts page.
 */
function sceneDocument(html: string, still = false) {
  const theme = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  return buildBoardCanvasDoc({
    html: stillPicture(html),
    mode: "static",
    theme,
    tokens: readBoardTokens(theme),
    reducedMotion: still,
  });
}

/** The scene of today or of one option: the drawing first, what follows under it. */
export function CardScenePanel({ preview, viewing, still = false }: { preview: Preview; viewing: string | null; still?: boolean }) {
  const { t } = useI18n();
  const inbox = useContext(CanvasOptionContext) !== undefined && !isObserver();
  const [theme,setTheme] = useState(() => typeof document === 'undefined' ? 'light' : document.documentElement.dataset.theme);
  useEffect(() => { const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme)); observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']}); return () => observer.disconnect(); }, []);
  const scene = (viewing ? preview.options[viewing] : null) ?? preview.today;
  const canvas = inbox && !!scene.html && /<script\b|data-peek-file\s*=|href\s*=\s*["']?(?:file:\/\/\/|\/(?:artifacts|sources)\/)/i.test(scene.html);
  const today = preview.today;
  const draws = useMemo(() => [today, ...Object.values(preview.options)].map(item => item.draw).filter((draw): draw is CardDraw => Boolean(draw)), [preview, today]);
  const changed = useMemo(() => changedRows(today, scene), [today, scene]);
  const srcDoc = useMemo(() => (!canvas && scene.html ? sceneDocument(scene.html, still) : null), [canvas, scene.html, still, theme]);
  const baseline = useMemo(() => (!canvas && today.html ? sceneDocument(today.html, still) : null), [canvas, today.html, still, theme]);
  return (
    <div className="cscene">
      {scene.caption && <p className="cscene__caption">{scene.caption}</p>}
      {scene.draw && <CardFigure still={still} draw={scene.draw} today={today.draw ?? scene.draw} all={draws} label={scene.caption ?? t.attention.card.preview} />}
      {canvas && scene.html && <BoardCanvas mode="live" html={scene.html} title={scene.caption ?? t.attention.card.preview}
        initialHeight={scene.height ?? 200} minHeight={80} maxHeight={720} />}
      {srcDoc && <ScenePicture still={still} src={srcDoc} baseline={baseline} height={scene.height ?? 200} title={scene.caption ?? t.attention.card.preview} />}
      {scene.steps?.length ? (
        <ol className="cscene__steps">{scene.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
      ) : null}
      {scene.rows?.length ? (
        <div className="cscene__tiles">
          {scene.rows.map(row => {
            const before = today.rows?.find(item => item.name === row.name)?.value;
            const moved = scene !== today && changed.has(row.name);
            return (
              <div key={`${viewing ?? 'today'}:${row.name}`} className={`cscene__tile${moved ? ' is-changed' : ''}`}>
                <span className="cscene__name">{row.name}</span>
                {moved && before && <s className="cscene__was">{before}</s>}
                <span className="cscene__value">{row.value}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Find the smallest changed elements; a removed child marks its surviving container. */
export function changedPictureRegions(before: Element | undefined, current: Element): Element[] {
  if (before?.isEqualNode(current)) return [];
  if (!before || before.tagName !== current.tagName || before.children.length !== current.children.length
    || before.getAttributeNames().some(name => before.getAttribute(name) !== current.getAttribute(name))
    || current.getAttributeNames().some(name => before.getAttribute(name) !== current.getAttribute(name))
    || [...before.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent).join('') !== [...current.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent).join('')) return [current];
  return [...current.children].flatMap((child, index) => changedPictureRegions(before.children[index], child));
}

/** Both inert frames stay mounted until the new document has loaded and faded in. */
function ScenePicture({ src, baseline, height, title, still }: { still: boolean; src: string; baseline: string | null; height: number; title: string }) {
  const root = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [picture, setPicture] = useState({ current: src, previous: null as string | null, ready: false });
  const [measured, setMeasured] = useState(height);
  const reduced = useReducedMotion() || still;
  if (picture.current !== src) {
    setPicture({ current: src, previous: reduced ? null : picture.current, ready: picture.previous === src });
    setMeasured(heights.current.get(src) ?? height);
  }
  useEffect(() => {
    if (reduced) {
      setPicture(current => current.previous ? { ...current, previous: null } : current);
      return;
    }
    if (!picture.previous || !picture.ready) return;
    const timer = setTimeout(() => setPicture(current => current.current === src ? { ...current, previous: null } : current), 220);
    return () => clearTimeout(timer);
  }, [picture.previous, picture.ready, src, reduced]);
  useLayoutEffect(() => {
    if (reduced || !picture.ready || src === baseline) return;
    const doc = root.current?.querySelector<HTMLIFrameElement>('.is-current')?.contentDocument;
    if (!doc?.body) return;
    const before = baseline ? new DOMParser().parseFromString(baseline, 'text/html') : null;
    // Stylesheets in either head or body can change every visible region.
    const styles = (document: Document) => [...document.querySelectorAll('style')].map(style => style.outerHTML).join('\n');
    const regions = before?.head.isEqualNode(doc.head) && styles(before) === styles(doc) ? changedPictureRegions(before.body, doc.body) : [doc.body];
    const outlines = regions.map(region => {
      const box = region.getBoundingClientRect();
      const outline = doc.createElement('div');
      outline.className = 'cscene__change';
      outline.setAttribute('aria-hidden', 'true');
      Object.assign(outline.style, { position: 'fixed', pointerEvents: 'none', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, outline: '2px solid var(--accent)', outlineOffset: '-2px', opacity: '0' });
      doc.body.append(outline);
      const animation = outline.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 1200, easing: 'ease-out' });
      animation.onfinish = () => outline.remove();
      return { outline, animation };
    });
    return () => outlines.forEach(({ outline, animation }) => { animation.cancel(); outline.remove(); });
  }, [src, baseline, picture.ready, reduced]);
  return <div ref={root} className={`cscene__frames${picture.previous && picture.ready && !reduced ? ' is-fading' : ''}`}>
    {[...(picture.previous ? [picture.previous] : []), picture.current].map(document => <iframe key={document} className={`cscene__picture${document === picture.previous ? ' is-previous' : ' is-current'}`}
      sandbox="allow-same-origin" srcDoc={document} inert tabIndex={-1} title={title} aria-hidden={document === picture.previous ? true : undefined}
      style={{ height: measured }} onLoad={event => {
        if (document !== src) return;
        const value = event.currentTarget.contentDocument?.body?.getBoundingClientRect().height;
        if (value && value > 0) { const measured = Math.min(PICTURE_MAX, Math.max(80, Math.ceil(value) + 2)); heights.current.set(document, measured); setMeasured(measured); }
        setPicture(current => current.current === document ? { ...current, ready: true } : current);
      }} />)}
  </div>;
}

/**
 * A card you read by looking: the drawing on one side, today and every option on the other. Pointing at an option shows
 * what it changes; clicking selects it. `options` is the option list the form already draws.
 */
export function CardDeck({ preview, viewing, onToday, options, inbox = false }: { inbox?: boolean; preview: Preview; viewing: string | null; onToday: () => void; options: ReactNode }) {
  const { t } = useI18n();
  const c = t.attention.card;
  if (inbox) return <section className="cdeck cdeck--inbox" aria-label={c.preview}>{options}<CardScenePanel still preview={preview} viewing={viewing} /></section>;
  return (
    <section className="cdeck" aria-label={c.preview}>
      <div className="cdeck__figure"><CardScenePanel preview={preview} viewing={viewing} /></div>
      <div className="cdeck__options">
        <button type="button" className={`cdeck__today${viewing === null ? ' is-on' : ''}`} aria-pressed={viewing === null} onClick={onToday}>{c.today}</button>
        {options}
      </div>
    </section>
  );
}
