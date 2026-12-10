/**
 * A ResizeObserver whose callback writes layout (a CSS variable, a width) must not write inside the observer
 * callback: the write resizes an observed element in the same frame, and the browser raises
 * "ResizeObserver loop completed with undelivered notifications" as a window error (#272, 3 client errors on
 * /inbox/:id on 15 Nov; #320, 20 errors from the chat reader on 17 Nov). `observeInFrame` runs `apply` once on the
 * next animation frame instead, so the size change it causes is observed in the following frame. `apply` should
 * write only values that changed.
 */
export function observeInFrame(targets: Element[], apply: () => void): () => void {
  const frame = inNextFrame(apply);
  const watch = new ResizeObserver(frame.schedule);
  for (const target of targets) watch.observe(target);
  addEventListener('resize', frame.schedule);
  apply();
  return () => { watch.disconnect(); removeEventListener('resize', frame.schedule); frame.cancel(); };
}

/** `schedule` runs `apply` once on the next animation frame, however often it is called before; `cancel` drops it. */
export function inNextFrame(apply: () => void): { schedule: () => void; cancel: () => void } {
  let frame = 0;
  return {
    schedule: () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(); }); },
    cancel: () => { if (frame) cancelAnimationFrame(frame); frame = 0; },
  };
}

/** Set a style property only when its value changes: an equal write still invalidates style. */
export function setStyle(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

/** Set a size in pixels only when it moves by 1 px or more: a sub-pixel rounding is not a new size. */
export function setPixels(element: HTMLElement, name: string, value: number) {
  const current = parseFloat(element.style.getPropertyValue(name));
  if (Number.isFinite(current) && Math.abs(current - value) < 1) return;
  element.style.setProperty(name, `${value}px`);
}
