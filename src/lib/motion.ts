import { flushSync } from 'react-dom';

let active: ViewTransition | null = null;
/** Commit the React change within the snapshot. Reduced motion uses the same update without animation. */
export function morph(update: () => void) {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // #364: the board under an open item peek does not fly its cards over the peek.
    || document.querySelector('aside.doc-peek')) { update(); return; }
  active?.skipTransition();
  const transition = document.startViewTransition(() => flushSync(update));
  active = transition;
  // A resize or a later transition can cancel the visual snapshot while the update still succeeds.
  void transition.ready.catch(() => undefined);
  void transition.finished.catch(() => undefined).finally(() => { if (active === transition) active = null; });
}
