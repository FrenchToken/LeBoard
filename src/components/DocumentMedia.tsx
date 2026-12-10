import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Captions, CaptionsOff, FileText, ImageOff, Maximize2, Play, RotateCcw, ScrollText, SkipBack, SkipForward, VideoOff,
} from 'lucide-react';
import type { ImageBlock, OriginalBlock, VideoBlock } from '../../shared/native-documents';
import type { SemanticSelectionPayload } from '../../shared/artifact-probes';
import { useI18n } from '../i18n';
import { Link } from '../router';
import { Dialog } from './Dialog';
import { SemanticFigureOverlay, resolveImageObservations } from './SemanticFigureOverlay';
import { VideoComments } from './VideoComments';
import type { PageNotesState } from './PageNotes';
import type { VideoNoteAnchor } from '../../shared/page-notes';
import { blockAnchor, bundleUrl, clock, parseVtt, sceneAt, scenesOf, type Cue } from '../lib/nativeDocument';

/*
 * The media of a native document, drawn by the board itself: images and
 * videos from this revision's bundle only, sized before they load, with their
 * text alternatives always within reach. A video's scenes can be stepped
 * through and replayed; its captions also read as a transcript. Playing a
 * video never marks anything read or learned.
 */

/** Reserved space: the block's own proportions, never taller than most of the screen. */
function mediaWidth(width: number, height: number, share = 0.8): string {
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  return `min(100%, ${Math.round(width)}px, calc(${share * 100}vh * ${ratio.toFixed(4)}))`;
}
const ratioOf = (width: number, height: number) => (width > 0 && height > 0 ? `${width} / ${height}` : '16 / 9');

/* ───────────── Image ───────────── */

export function DocumentImage({
  block,
  contentBase,
  artifactId,
  selectedObsIds,
  onSemanticSelect,
  onSemanticCompare,
}: {
  block: ImageBlock;
  contentBase: string | null;
  artifactId?: string;
  selectedObsIds?: string[];
  onSemanticSelect?: (payload: SemanticSelectionPayload) => void;
  onSemanticCompare?: (payload: SemanticSelectionPayload) => void;
}) {
  const { t } = useI18n();
  const I = t.artifacts.native.image;
  const url = bundleUrl(contentBase, block.src);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const alt = block.decorative ? '' : block.alt;
  const semantic = useMemo(
    () => (onSemanticSelect && onSemanticCompare ? resolveImageObservations(artifactId, block) : null),
    [artifactId, block, onSemanticSelect, onSemanticCompare],
  );
  return (
    <figure id={blockAnchor(block.id)} data-block-id={block.id} className={`nmedia nimage${block.wide ? ' is-wide' : ''}`}>
      {url && !failed
        ? semantic
          ? (
            <SemanticFigureOverlay
              blockId={block.id}
              dataVersion={semantic.dataVersion}
              observations={semantic.observations}
              imageUrl={url}
              alt={alt}
              width={block.width}
              height={block.height}
              style={{ width: mediaWidth(block.width, block.height, 0.85), aspectRatio: ratioOf(block.width, block.height) }}
              selectedIds={selectedObsIds ?? []}
              onSelect={onSemanticSelect!}
              onCompare={onSemanticCompare!}
              onImageError={() => setFailed(true)}
              locale={t.locale.startsWith('fr') ? 'fr' : 'en'}
            />
          )
          : <img className="nimage__img" src={url} width={block.width} height={block.height} alt={alt} loading="lazy" decoding="async"
            referrerPolicy="no-referrer" style={{ width: mediaWidth(block.width, block.height, 0.85), aspectRatio: ratioOf(block.width, block.height) }}
            onClick={() => setZoomed(true)} onError={() => setFailed(true)} />
        : (
          <div className="nmedia__missing" role="img" aria-label={alt || I.unavailable}
            style={{ width: mediaWidth(block.width, block.height, 0.5), aspectRatio: ratioOf(block.width, block.height) }}>
            <ImageOff size={20} aria-hidden="true" />
            <span>{I.unavailable}</span>
            {alt && <span className="nmedia__alt">{alt}</span>}
          </div>
        )}
      {(block.caption || (url && !failed)) && (
        <figcaption className="nmedia__caption">
          {block.caption && <span>{block.caption}</span>}
          {url && !failed && (
            <button type="button" className="icon-btn icon-btn--sm nmedia__open" aria-haspopup="dialog" aria-label={I.enlarge} title={I.enlarge} onClick={() => setZoomed(true)}>
              <Maximize2 size={13} aria-hidden="true" />
            </button>
          )}
        </figcaption>
      )}
      {/* Larger, over the page: Escape or the backdrop closes it, and focus returns to where you were. */}
      {url && !failed && (
        <Dialog open={zoomed} onClose={() => setZoomed(false)} title={block.caption || alt || I.enlarge} size="lg" className="nzoom">
          <div className="dialog__body nzoom__body">
            <img className="nzoom__img" src={url} width={block.width} height={block.height} alt={alt} decoding="async" referrerPolicy="no-referrer"
              style={{ aspectRatio: ratioOf(block.width, block.height) }} />
          </div>
          <div className="dialog__foot nzoom__foot">
            <a className="subtle-link" href={url} target="_blank" rel="noreferrer noopener">{I.openFile}<ArrowUpRight size={12} aria-hidden="true" /></a>
            <button type="button" className="btn btn--secondary btn--sm" data-autofocus onClick={() => setZoomed(false)}>{I.close}</button>
          </div>
        </Dialog>
      )}
    </figure>
  );
}

/* ───────────── Captions ───────────── */

type CaptionState = { status: 'none' | 'loading' | 'ready' | 'failed'; cues: Cue[]; tracks: { src: string; url: string; lang: string; label: string; default: boolean }[] };
type CaptionSource = VideoBlock['captions'][number] & { url: string };
const MAX_CAPTION_BYTES = 512 * 1024;

/**
 * Each caption file read once from the bundle, as text (never HTML), and
 * handed to the video as a local copy: the video itself needs no special
 * access, and the transcript comes from the same cues.
 */
function useCaptions(contentBase: string | null, captions: VideoBlock['captions'], preferred: string): CaptionState {
  const sources = useMemo(() => (Array.isArray(captions) ? captions : []).flatMap((caption): CaptionSource[] => {
    const url = bundleUrl(contentBase, caption.src);
    return url ? [{ ...caption, url }] : [];
  }), [captions, contentBase]);
  const key = sources.map(source => source.url).join('\n');
  const [state, setState] = useState<CaptionState>({ status: sources.length ? 'loading' : 'none', cues: [], tracks: [] });

  useEffect(() => {
    if (!sources.length) { setState({ status: 'none', cues: [], tracks: [] }); return; }
    const controller = new AbortController();
    const made: string[] = [];
    setState({ status: 'loading', cues: [], tracks: [] });
    void Promise.all(sources.map(async source => {
      try {
        const response = await fetch(source.url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) return null;
        const text = await response.text();
        if (text.length > MAX_CAPTION_BYTES) return null;
        const cues = parseVtt(text);
        if (!cues) return null;
        const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
        made.push(url);
        return { source, url, cues };
      } catch { return null; }
    })).then(results => {
      if (controller.signal.aborted) return;
      const read = results.filter((item): item is NonNullable<typeof item> => item !== null);
      if (!read.length) { setState({ status: 'failed', cues: [], tracks: [] }); return; }
      // `main` gives the transcript its cues. Only a source with `default: true` turns captions on at load (#392).
      const main = read.find(item => item.source.default) ?? read.find(item => item.source.lang === preferred) ?? read[0];
      setState({
        status: 'ready',
        cues: main.cues,
        tracks: read.map(item => ({ src: item.source.src, url: item.url, lang: item.source.lang, label: item.source.label, default: item.source.default === true })),
      });
    });
    return () => {
      controller.abort();
      made.forEach(url => URL.revokeObjectURL(url));
    };
    // `key` stands for the sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, preferred]);
  return state;
}

/* ───────────── Video ───────────── */

export function DocumentVideo({ block, contentBase, lang, notes }: { block: VideoBlock; contentBase: string | null; lang: string; notes?: PageNotesState }) {
  const { t } = useI18n();
  const V = t.artifacts.native.video;
  const src = bundleUrl(contentBase, block.src);
  const [time, setTime] = useState(0);
  const [comment, setComment] = useState<VideoNoteAnchor | null>(null);
  const poster = bundleUrl(contentBase, block.poster) ?? undefined;
  const video = useRef<HTMLVideoElement>(null);
  const captions = useCaptions(contentBase, block.captions, lang);
  const [unsupported] = useState(() => typeof document !== 'undefined' && document.createElement('video').canPlayType(block.mime) === '');
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [scene, setScene] = useState(-1);
  const [cue, setCue] = useState(-1);
  const [ended, setEnded] = useState<number | null>(null);
  const [overlayOff, setOverlayOff] = useState(false);
  const stopAt = useRef<number | null>(null);
  const seekingByUs = useRef(false);
  const scenes = useMemo(() => scenesOf(block, duration), [block, duration]);
  const playable = Boolean(src) && !failed && !unsupported;
  const hasCaptions = (block.captions?.length ?? 0) > 0;

  const onTime = useCallback(() => {
    const element = video.current;
    if (!element) return;
    const now = element.currentTime;
    setTime(now);
    if (stopAt.current !== null && now >= stopAt.current - 0.05) {
      element.pause();
      stopAt.current = null;
      setEnded(sceneAt(scenes, Math.max(0, now - 0.1)));
    }
    setScene(sceneAt(scenes, now));
    if (captions.cues.length) {
      let index = -1;
      for (let i = 0; i < captions.cues.length; i += 1) { if (captions.cues[i].start <= now) index = i; else break; }
      setCue(index);
    }
  }, [scenes, captions.cues]);

  function seek(time: number, until: number | null) {
    const element = video.current;
    if (!element) return;
    seekingByUs.current = true;
    stopAt.current = until;
    setEnded(null);
    element.currentTime = Math.max(0, time);
    void element.play().catch(() => undefined);
  }
  /**
   * #398: a click on a transcript time plays where he can see it. The player comes fully into view (the least scroll
   * that does it), and the transcript scrolls inside its own box so the clicked line stays visible under the scenes.
   * The player is never pinned over the page: nothing ever covers the scene rows or the transcript.
   */
  function seekFromTranscript(time: number, row: HTMLElement) {
    seek(time, null);
    const stage = video.current?.closest<HTMLElement>('.nvideo__stage');
    if (!stage) return;
    // The clicked line goes to the top of the transcript's own box: the shortest path from the player down to it.
    const list = row.closest<HTMLElement>('.ntranscript');
    if (list) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
    // #398 (third Sol pass): then the reader scrolls so the player and that line are both in view: the whole player when
    // both fit, else the line at the bottom with as much of the player above it as the screen holds.
    let scroller: HTMLElement | null = stage.parentElement;
    while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
    const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    const player = stage.getBoundingClientRect(), line = row.getBoundingClientRect(), margin = 16;
    const lowest = line.bottom - (view.bottom - margin); // the least the view must move down so the line shows
    const highest = player.top - (view.top + margin);    // the most it can move down with the whole player showing
    // Third Sol pass: when both do not fit, keep the player's own control row (its last 60 px) above the line.
    const controls = player.bottom - 60 - (view.top + margin);
    const by = lowest <= highest ? Math.min(Math.max(0, lowest), highest) : lowest <= controls ? Math.min(Math.max(0, lowest), controls) : lowest;
    const delta = player.top - margin >= view.top && line.bottom + margin <= view.bottom ? 0 : by;
    if (delta) { if (scroller) scroller.scrollTop += delta; else window.scrollBy(0, delta); }
  }
  const playScene = (index: number) => { const target = scenes[index]; if (target) seek(target.start, target.end); };
  const replayIndex = ended ?? (scene >= 0 ? scene : 0);

  // Your own seek or pause outside a scene ends the scene's stop point; the board never fights the controls.
  function onSeeking() {
    if (seekingByUs.current) { seekingByUs.current = false; return; }
    stopAt.current = null;
    setEnded(null);
  }

  // A caption track the browser refuses: the transcript still has the cues.
  const watchTrack = useCallback((element: HTMLTrackElement | null) => {
    if (!element) return;
    element.addEventListener('error', () => setOverlayOff(true), { once: true });
  }, []);

  const stageStyle = { width: mediaWidth(block.width, block.height), aspectRatio: ratioOf(block.width, block.height) };

  return (
    <figure id={blockAnchor(block.id)} className={`nmedia nvideo${block.wide ? ' is-wide' : ''}`}>
      {playable
        ? (
          <div className="nvideo__stage" style={stageStyle}>
            <video ref={video} className="nvideo__video" src={src ?? undefined} poster={poster} width={block.width} height={block.height}
              crossOrigin="anonymous" controls preload="metadata" playsInline
              onLoadedMetadata={event => { const value = event.currentTarget.duration; setDuration(Number.isFinite(value) ? value : null); }}
              onTimeUpdate={onTime} onSeeked={onTime} onPause={onTime} onSeeking={onSeeking} onError={() => setFailed(true)}>
              {captions.tracks.map(track => (
                <track key={track.url} ref={watchTrack} kind="captions" src={track.url} srcLang={track.lang} label={track.label} default={track.default} />
              ))}
            </video>
          </div>
        )
        : (
          <div className="nmedia__missing nvideo__missing" style={{ ...stageStyle, backgroundImage: poster ? `url("${poster}")` : undefined }} role="note">
            <span className="nvideo__missing-text"><VideoOff size={18} aria-hidden="true" />{src ? V.failed : V.unavailable}</span>
            {src && (
              <a className="btn btn--secondary btn--sm" href={src} target="_blank" rel="noreferrer noopener">
                <ArrowUpRight size={13} aria-hidden="true" />{V.openFile}
              </a>
            )}
          </div>
        )}

      <figcaption className="nmedia__caption nvideo__caption">
        {block.caption && <span>{block.caption}</span>}
        {!hasCaptions && <span className="tag"><CaptionsOff size={11} aria-hidden="true" />{V.noCaptions}</span>}
        {hasCaptions && captions.status === 'ready' && overlayOff && <span className="tag tag--warn"><CaptionsOff size={11} aria-hidden="true" />{V.captionsOff}</span>}
      </figcaption>

      {notes && playable && <button type="button" data-note-skip className="btn btn--ghost video-comments__add" disabled={!duration} onClick={() => {
        const element = video.current; if (!element) return;
        element.pause(); stopAt.current = null;
        let frame: string | null = null;
        try {
          if (element.readyState >= 2 && element.videoWidth) {
            const canvas = document.createElement('canvas');
            const scale = Math.min(1, 480 / element.videoWidth, 480 / element.videoHeight);
            canvas.width = Math.max(1, Math.round(element.videoWidth * scale)); canvas.height = Math.max(1, Math.round(element.videoHeight * scale));
            canvas.getContext('2d')!.drawImage(element, 0, 0, canvas.width, canvas.height);
            const captured = canvas.toDataURL('image/jpeg', 0.75);
            frame = captured.startsWith('data:image/jpeg;base64,') && captured.length <= 350_000 ? captured : null;
          }
        } catch { /* Some players cannot expose a frame. The question still goes. */ }
        setComment({ blockId: block.id, src: block.src, time: element.currentTime, duration: duration!, frame });
      }}>{t.pageNotes.commentAt(clock(time))}</button>}
      {notes && <VideoComments state={notes} blockId={block.id} duration={duration ?? block.duration ?? null} draft={comment} onClose={() => setComment(null)}
        onSeek={at => { const element = video.current; if (element) { element.pause(); stopAt.current = null; element.currentTime = at; } }} />}

      {playable && scenes.length > 0 && (
        <SceneSteps scenes={scenes} current={scene} ended={ended} replayIndex={replayIndex} onPlay={playScene} />
      )}

      {block.description && (
        hasCaptions
          ? <details className="nvideo__more"><summary><FileText size={12} aria-hidden="true" />{V.description}</summary><p className="nvideo__description">{block.description}</p></details>
          : <div className="nvideo__about"><p className="nvideo__label">{V.description}</p><p className="nvideo__description">{block.description}</p></div>
      )}

      {hasCaptions && (
        <details className="nvideo__more nvideo__more--transcript">
          <summary><ScrollText size={12} aria-hidden="true" />{V.transcript}</summary>
          {captions.status === 'loading' && <p className="muted">{V.transcriptLoading}</p>}
          {captions.status === 'failed' && <p className="muted"><Captions size={12} aria-hidden="true" /> {V.transcriptFailed}</p>}
          {captions.status === 'ready' && (captions.cues.length === 0
            ? <p className="muted">{V.transcriptEmpty}</p>
            : (
              <ol className="ntranscript">
                {captions.cues.map((item, index) => (
                  <li key={`${item.start}-${index}`} className={index === cue ? 'is-current' : undefined}>
                    {playable
                      ? <button type="button" className="ntranscript__time" aria-label={V.seek(clock(item.start))} onClick={event => seekFromTranscript(item.start, event.currentTarget.closest('li')!)}>{clock(item.start)}</button>
                      : <span className="ntranscript__time">{clock(item.start)}</span>}
                    <span className="ntranscript__text">{item.text}</span>
                  </li>
                ))}
              </ol>
            ))}
        </details>
      )}
    </figure>
  );
}

function SceneSteps({ scenes, current, ended, replayIndex, onPlay }: {
  scenes: ReturnType<typeof scenesOf>; current: number; ended: number | null; replayIndex: number; onPlay: (index: number) => void;
}) {
  const { t } = useI18n();
  const V = t.artifacts.native.video;
  const shown = current >= 0 ? current : null;
  const previous = shown === null ? -1 : shown - 1;
  const next = shown === null ? 0 : shown + 1;
  return (
    <div className="nscenes" role="group" aria-label={V.scenesLabel}>
      <div className="nscenes__bar">
        <button type="button" className="icon-btn icon-btn--sm" disabled={previous < 0} aria-label={V.previous} title={V.previous} onClick={() => onPlay(previous)}>
          <SkipBack size={14} aria-hidden="true" />
        </button>
        <p className="nscenes__now" aria-live="polite">
          {shown !== null
            ? <><span className="nscenes__of">{V.sceneOf(shown + 1, scenes.length)}</span><span className="nscenes__current">{scenes[shown].title}</span></>
            : <span className="nscenes__of">{V.scenes} · {scenes.length}</span>}
        </p>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPlay(replayIndex)}>
          <RotateCcw size={13} aria-hidden="true" />{V.replay}
        </button>
        <button type="button" className="icon-btn icon-btn--sm" disabled={next >= scenes.length} aria-label={V.next} title={V.next} onClick={() => onPlay(next)}>
          <SkipForward size={14} aria-hidden="true" />
        </button>
      </div>
      {ended !== null && <p className="nscenes__ended" role="status">{V.stopped}</p>}
      <ol className="nscenes__list">
        {scenes.map((item, index) => (
          <li key={item.id}>
            <button type="button" className={`nscene${index === current ? ' is-current' : ''}`} aria-current={index === current ? 'step' : undefined}
              aria-label={V.play(item.title)} onClick={() => onPlay(index)}>
              <span className="nscene__n" aria-hidden="true">{index === current ? <Play size={10} /> : index + 1}</span>
              <span className="nscene__title">{item.title}</span>
              <span className="nscene__time">{V.range(clock(item.start), item.end !== null ? clock(item.end) : null)}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ───────────── A part kept as in the original ───────────── */

export function DocumentOriginal({ block, originalHref }: { block: OriginalBlock; originalHref: string | null }) {
  const { t } = useI18n();
  const O = t.artifacts.native.original;
  const reason = O.reasons[block.reason] ?? null;
  return (
    <aside id={blockAnchor(block.id)} className="norig" aria-label={O.label}>
      <p className="norig__label"><FileText size={12} aria-hidden="true" /><span>{O.label}</span>{reason && <span className="norig__reason">· {reason}</span>}</p>
      <div className="norig__text">{block.text}</div>
      {originalHref && <Link className="subtle-link norig__open" to={originalHref}>{O.open}<ArrowUpRight size={12} aria-hidden="true" /></Link>}
    </aside>
  );
}
