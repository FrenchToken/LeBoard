import type { Frame, Page } from 'playwright-core';

/*
 * #595 B2: SVG text must stay in its box. Runs in the browser on every rendered <svg> of a document. For each <text>, its box
 * must stay inside the viewBox, and inside the smallest <rect> that contains its anchor point when such a rect exists
 * (tolerance 1 px, measured on screen). `probe` is self-contained: Playwright serialises it into the page.
 */
export type SvgOverflow = { text: string; px: number; side: string; inside: 'viewBox' | 'rect' };
export const SVG_TOLERANCE_PX = 1;

export function probe(tolerance: number): SvgOverflow[] {
  const out: SvgOverflow[] = [];
  for (const svg of Array.from(document.querySelectorAll('svg'))) {
    if (svg.getClientRects().length === 0 || getComputedStyle(svg).visibility === 'hidden' || svg.closest('defs')) continue;
    const root = svg.getScreenCTM();
    if (!root) continue;
    const vb = svg.viewBox.baseVal;
    const view = vb && vb.width > 0 ? { x: vb.x, y: vb.y, w: vb.width, h: vb.height } : { x: 0, y: 0, w: svg.clientWidth, h: svg.clientHeight };
    const toRoot = (el: SVGGraphicsElement) => { const m = el.getScreenCTM(); return m ? root.inverse().multiply(m) : null; };
    const boxOf = (el: SVGGraphicsElement) => {
      const m = toRoot(el); if (!m) return null; const b = el.getBBox();
      const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    };
    const scale = root.a || 1;
    const rects = Array.from(svg.querySelectorAll('rect')).flatMap(r => { if (r.closest('defs') || r.getClientRects().length === 0) return []; const b = boxOf(r); return b ? [b] : []; });
    for (const text of Array.from(svg.querySelectorAll('text'))) {
      const label = (text.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!label || text.getClientRects().length === 0) continue;
      const box = boxOf(text); if (!box) continue;
      const m = toRoot(text)!;
      const ax = text.x.baseVal.length ? new DOMPoint(text.x.baseVal[0].value, 0).matrixTransform(m).x : (box.left + box.right) / 2;
      const ay = (box.top + box.bottom) / 2;
      const home = rects.filter(r => ax >= r.left && ax <= r.right && ay >= r.top && ay <= r.bottom)
        .sort((a, b) => (a.right - a.left) * (a.bottom - a.top) - (b.right - b.left) * (b.bottom - b.top))[0];
      const check = (frame: { left: number; right: number; top: number; bottom: number }, inside: 'viewBox' | 'rect') => {
        const sides: Array<[string, number]> = [['left', frame.left - box.left], ['right', box.right - frame.right], ['top', frame.top - box.top], ['bottom', box.bottom - frame.bottom]];
        const [side, over] = sides.sort((a, b) => b[1] - a[1])[0];
        if (over * scale > tolerance) out.push({ text: label.slice(0, 60), px: Math.round(over * scale * 10) / 10, side, inside });
      };
      check({ left: view.x, right: view.x + view.w, top: view.y, bottom: view.y + view.h }, 'viewBox');
      if (home) check(home, 'rect');
    }
  }
  return out;
}

/** The overflows of one document, in px. A frame is read like the page: its own SVGs only. */
export async function svgOverflows(target: Page | Frame | null): Promise<SvgOverflow[]> {
  if (!target) return [];
  // tsx wraps inner functions in __name(); the page has none (run.ts sets the same shim in each context).
  return target.evaluate(`(() => { globalThis.__name ??= v => v; return (${probe.toString()})(${SVG_TOLERANCE_PX}); })()`) as Promise<SvgOverflow[]>;
}

export const svgLine = (o: SvgOverflow, capture: string) => ({
  check: `svg text fits its box (${capture})`, level: 'fail' as const,
  detail: `"${o.text}" overflows the ${o.inside} by ${o.px} px on the ${o.side}`,
});
