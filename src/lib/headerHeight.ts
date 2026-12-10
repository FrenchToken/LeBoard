import { useLayoutEffect } from 'react';
import { useRoute } from '../router';
import { inNextFrame, setStyle } from './frameResize';

/** Sticky rows follow the actual page header when labels wrap or a pane narrows it. */
export function useHeaderHeight() {
  const route = useRoute();
  useLayoutEffect(() => {
    const main = document.getElementById('main');
    if (!main) return;
    let header: Element | null = null;
    const measure = () => {
      const height = header && getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0;
      setStyle(main, '--header-h', `${height}px`);
    };
    // #320: the header sits inside `main`; its new height is written on the next frame, not in the callback.
    const frame = inNextFrame(measure);
    const resize = new ResizeObserver(frame.schedule);
    const find = () => {
      const next = main.querySelector('[data-page-header], .view__head, .page-head');
      if (next === header) return;
      resize.disconnect(); header = next;
      if (header) resize.observe(header);
      measure();
    };
    const mutations = new MutationObserver(find);
    mutations.observe(main, { childList: true, subtree: true });
    find();
    return () => { mutations.disconnect(); resize.disconnect(); frame.cancel(); main.style.removeProperty('--header-h'); };
  }, [route.view]);
}
