import type { Difference } from './png';

/*
 * The decisions of `npm run card:check`, as pure functions of measured numbers (boxes, pixel differences, texts).
 * The browser part (run.ts) only measures; nothing here touches a page. Each check returns a Finding with its numbers.
 */

export type Level = 'pass' | 'fail' | 'warn';
export interface Finding { check: string; level: Level; detail: string }
export type Kind = 'screen' | 'study' | 'fact' | 'other';

export const TOLERANCE_PX = 1;
export const MIN_FONT_PX = 14;
/** Two answers show the same screen when fewer than 10% of pixels changed and no filled area changed: thin lines (an outline) are not another screen. */
export const SAME_SCREEN = { changed: 0.1, filled: 0.003 } as const;

const finding = (check: string, ok: boolean, detail: string, level: Level = ok ? 'pass' : 'fail'): Finding => ({ check, level, detail });
const r = (n: number) => String(Math.round(n * 10) / 10);
const pct = (n: number) => `${Math.round(n * 10_000) / 100}%`;

/** The kind of question decides what a click must do. `document` is the card as the Board stores it. */
export function cardKind(doc: { kind?: string; subject?: string }): Kind {
  if (doc.kind === 'fact') return 'fact';
  if (doc.subject === 'ui') return 'screen';
  if (doc.subject === 'system') return 'study';
  return 'other';
}

export interface Box { x: number; y: number; w: number; h: number }

/** The visible pane is the pane's box inside the window. */
export function visiblePane(pane: { top: number; bottom: number }, windowHeight: number) {
  return { top: Math.max(pane.top, 0), bottom: Math.min(pane.bottom, windowHeight) };
}

/** a. On arrival at a part, the top of its region is inside the visible pane. */
export function arrivalInView(part: string, regionTop: number | null, pane: { top: number; bottom: number }): Finding {
  const name = `a ${part}: region in view on arrival`;
  if (regionTop === null) return finding(name, false, `no element has data-mb-step="${part}" in the page`);
  const ok = regionTop >= pane.top - TOLERANCE_PX && regionTop < pane.bottom;
  return finding(name, ok, `region top ${r(regionTop)} px, visible pane ${r(pane.top)}..${r(pane.bottom)} px${ok ? '' : regionTop < pane.top ? ' (above the pane: the top is cut)' : ' (below the pane)'}`);
}

/** The share of pixels that changed, and whether that counts as another screen. */
export function isSameScreen(diff: Difference): boolean {
  if (!diff.sameSize) return false;
  return diff.changed < SAME_SCREEN.changed && diff.filled < SAME_SCREEN.filled;
}

/** One picture of the region: a visible element tagged data-mb-fidelity (`key` is its index among the tagged elements), or the whole region as a fallback. */
export interface Shot<P> { key: string; picture: P | null }

/**
 * The difference between what two answers show. Which tagged elements are visible counts; then their pixels, element by element.
 * The whole difference is the largest one among the elements. A missing picture (not in the pane) adds no pixel information.
 */
export function diffShots<P>(a: Array<Shot<P>>, b: Array<Shot<P>>, diff: (x: P, y: P) => Difference): Difference {
  const keys = (shots: Array<Shot<P>>) => shots.map(shot => shot.key).sort().join('|');
  if (keys(a) !== keys(b)) return { sameSize: false, changed: 1, filled: 1 };
  let worst: Difference = { sameSize: true, changed: 0, filled: 0 };
  for (const x of a) {
    const y = b.find(shot => shot.key === x.key);
    if (!y || !x.picture || !y.picture) continue;
    const d = diff(x.picture, y.picture);
    if (!d.sameSize) return d;
    worst = { sameSize: true, changed: Math.max(worst.changed, d.changed), filled: Math.max(worst.filled, d.filled) };
  }
  return worst;
}

/** b, fallback: the region has no element tagged data-mb-fidelity, so the whole region was compared (a banner can then fool the check). */
export function wholeRegionFallback(part: string): Finding {
  return finding(`b ${part}: pictures compared`, false, `no visible element tagged data-mb-fidelity in the region: compared the whole region, so a changing caption or banner can pass for a changing screen`, 'warn');
}

/** The screen of a part must not change before any click. `diff` is between two captures 1.5 s apart. */
export function stillWithoutClick(part: string, diff: Difference): Finding {
  const same = isSameScreen(diff);
  return finding(`b ${part}: screen still without a click`, same, same ? `two captures 1.5 s apart: ${pct(diff.changed)} of pixels differ` : `the screen changes without a click (${diff.sameSize ? `${pct(diff.changed)} of pixels differ, ${pct(diff.filled)} once thin lines are ignored` : 'the picture or its size changed'})`);
}

/** b. Each answer shows a screen unlike the others'. `diffs` holds one Difference per pair of answers, in the order of `pairs`. */
export function answersDiffer(part: string, pairs: Array<{ a: string; b: string; diff: Difference }>): Finding[] {
  const same = pairs.filter(pair => isSameScreen(pair.diff));
  if (same.length) return same.map(pair => finding(`b ${part}: answers differ`, false, `answers ${pair.a} and ${pair.b} show the same screen (${pct(pair.diff.changed)} of pixels differ, ${pct(pair.diff.filled)} once thin lines are ignored)`));
  if (!pairs.length) return [finding(`b ${part}: answers differ`, true, 'fewer than two answers')];
  const least = pairs.reduce((m, p) => (p.diff.changed < m.diff.changed ? p : m));
  return [finding(`b ${part}: answers differ`, true, `${pairs.length} pairs differ; the closest, ${least.a} and ${least.b}, differ by ${pct(least.diff.changed)} of pixels`)];
}

/** c. One screen is readable at a time: the region keeps one height whatever the answer. */
export function heightsConstant(part: string, heights: Record<string, number>): Finding {
  const entries = Object.entries(heights);
  const values = entries.map(([, h]) => h);
  const spread = values.length ? Math.max(...values) - Math.min(...values) : 0;
  return finding(`c ${part}: region height constant`, spread <= TOLERANCE_PX, `${entries.map(([k, h]) => `${k} ${r(h)}`).join(', ')}; spread ${r(spread)} px`);
}

export interface Snapshot { [name: string]: number }

/** d. After a click, nothing but the picture moves. Each snapshot maps a name to a position or a size in px. */
export function nothingElseMoves(label: string, before: Snapshot, after: Snapshot): Finding {
  const moved = Object.keys(before).filter(name => Math.abs((after[name] ?? NaN) - before[name]) > TOLERANCE_PX || !(name in after));
  if (!moved.length) return finding(`d ${label}: nothing else moves`, true, `${Object.keys(before).length} positions held within ${TOLERANCE_PX} px`);
  return finding(`d ${label}: nothing else moves`, false, moved.map(name => `${name} ${r(before[name])} -> ${r(after[name])}`).join('; '));
}

const LABEL = /^\s*(trade-?offs?|risks?|going back)\s*([:·\-–—,/]|$)/i;
/** e. A row label that names trade-off, risk or going back. Text of leaf elements only. A warning: one measured line is allowed. */
export function tradeoffRows(part: string, texts: string[]): Finding {
  const rows = texts.filter(text => text.trim().length <= 120 && LABEL.test(text));
  if (!rows.length) return finding(`e ${part}: no trade-off rows`, true, 'none found');
  const unique = [...new Set(rows.map(text => text.trim().replace(/\s+/g, ' ')))];
  return finding(`e ${part}: no trade-off rows`, false, `${rows.length} row label${rows.length === 1 ? '' : 's'}, for example "${unique[0].slice(0, 60)}"`, 'warn');
}

/** f. No horizontal scroll of the page, text at least 14 px, no client error. */
export function noSidewaysScroll(label: string, widths: { documentWidth: number; windowWidth: number }): Finding {
  return finding(`f ${label}: no sideways scroll`, widths.documentWidth <= widths.windowWidth + TOLERANCE_PX, `document ${r(widths.documentWidth)} px, window ${r(widths.windowWidth)} px`);
}
export function textSize(part: string, smallest: number | null): Finding {
  return finding(`f ${part}: text at least ${MIN_FONT_PX} px`, smallest === null || smallest >= MIN_FONT_PX, `smallest ${smallest === null ? 'no text found' : `${r(smallest)} px`}`);
}
export function clientErrors(errors: string[]): Finding {
  return finding('f client errors', errors.length === 0, errors.length ? `${errors.length}: ${errors[0].slice(0, 120)}` : 'zero');
}

/** `scrolls`: the ancestor scrolls (overflow auto or scroll), so what it hides is reached by scrolling; otherwise (hidden, clip) it is cut. */
export interface ButtonBox { label: string; bottom: number; borderBottom: number; clippedBy: Array<{ name: string; bottom: number; scrolls: boolean }>; contentClipped: boolean }
/**
 * Any card: every answer button is whole. A real cut fails: the nearest ancestor that ends before the button's bottom has
 * overflow hidden or clip, or the button's own content is clipped. When that ancestor scrolls, the button is below the fold:
 * a warning, since the owner scrolls the column to reach it.
 */
export function buttonsWhole(buttons: ButtonBox[]): Finding {
  const name = 'answer buttons whole';
  if (!buttons.length) return finding(name, false, 'no answer button found');
  const cuts: string[] = [], folds: Array<{ label: string; under: number }> = [];
  for (const button of buttons) {
    // The nearest ancestor that ends before the button decides; the ones around it repeat it.
    const parent = button.clippedBy.find(p => button.bottom > p.bottom + 0.5);
    if (parent && !parent.scrolls) cuts.push(`"${button.label}" ends at ${r(button.bottom)} px under ${parent.name} (visible to ${r(parent.bottom)})`);
    else if (parent) folds.push({ label: button.label, under: button.bottom - parent.bottom });
    if (button.contentClipped) cuts.push(`"${button.label}" clips its content`);
  }
  if (cuts.length) return finding(name, false, cuts.join('; '));
  if (folds.length) {
    const worst = folds.reduce((m, f) => (f.under > m.under ? f : m));
    return finding(name, false, `the last answer is ${r(worst.under)} px under the fold at this size: he scrolls the column to reach it ("${worst.label}")`, 'warn');
  }
  const last = buttons[buttons.length - 1];
  return finding(name, true, `${buttons.length} buttons, last "${last.label}" bottom ${r(last.bottom)} px, border ${r(last.borderBottom)} px`);
}

/** Any card: « Send answer » is in the window, not covered, and the window does not scroll sideways. */
export function sendReachable(send: { box: Box | null; covered: boolean }, window: { width: number; height: number; documentWidth: number }): Finding {
  if (!send.box) return finding('send answer reachable', false, 'no « Send answer » button found');
  const { x, y, w, h } = send.box;
  const inside = x >= 0 && y >= 0 && x + w <= window.width && y + h <= window.height;
  const ok = inside && !send.covered && window.documentWidth <= window.width + TOLERANCE_PX;
  return finding('send answer reachable', ok, `button ${r(x)},${r(y)} ${r(w)}x${r(h)} in a ${window.width}x${window.height} window${send.covered ? ', covered by another element' : ''}${window.documentWidth > window.width + TOLERANCE_PX ? `, page ${window.documentWidth} px wide` : ''}`);
}

/** A study: each option's column or block is visible at once, and a click removes no content. */
export function studyVisible(options: Array<{ label: string; visible: boolean; inWindow: boolean }>, scrolls: boolean): Finding {
  const hidden = options.filter(option => !option.visible || !option.inWindow).map(option => option.label);
  const ok = !hidden.length && !scrolls;
  return finding('study: every option visible at once', ok, `${options.length - hidden.length} of ${options.length} options in view${hidden.length ? `; not in view: ${hidden.join(', ')}` : ''}${scrolls ? '; the comparison scrolls sideways' : ''}`);
}
/**
 * The options a study marks as chosen, by label. #595: OptionsCompare marks its item with the class `is-checked`; the study the
 * Board draws (document.decision, DecisionCard.tsx) marks its button with aria-pressed="true". Both count.
 */
export function markedOptions(items: Array<{ text: string; isChecked: boolean; pressed: string | null }>, labels: string[]): string[] {
  return items.filter(item => item.isChecked || item.pressed === 'true').map(item => labels.find(label => item.text.startsWith(label)) ?? item.text.slice(0, 40));
}
export function studyClick(label: string, checked: string[], expected: string, textBefore: string[], textAfter: string[]): Finding {
  const gone = textBefore.filter(text => !textAfter.includes(text));
  const ok = checked.length === 1 && checked[0] === expected && !gone.length;
  return finding(`study ${label}: click marks one, nothing disappears`, ok, `marked: ${checked.length ? checked.join(', ') : 'none'}${gone.length ? `; gone: ${gone.slice(0, 2).map(text => `"${text.slice(0, 40)}"`).join(', ')}` : ''}`);
}

/**
 * #595: a study drawn by the Board (document.decision). After a click and a scroll to the last row, the chosen option's
 * button is still in the window and not covered (the head row stays in view), and every row marks the chosen column.
 */
export function studyChosenInView(label: string, seen: { inView: boolean; covered: boolean; rows: number; marked: number }): Finding {
  const ok = seen.inView && !seen.covered && seen.marked === seen.rows;
  const where = !seen.inView ? 'the chosen option leaves the window at the last row' : seen.covered ? 'the chosen option is covered at the last row' : 'the chosen option stays in view at the last row';
  return finding(`study ${label}: chosen column in view`, ok, `${where}; ${seen.marked} of ${seen.rows} rows mark the chosen column`);
}

/** #595: a screen question without a page shows its scene in the right pane; on arrival its top is in the visible pane. */
export function sceneInPane(part: string, scene: { inPane: boolean; top: number } | null, pane: { top: number; bottom: number } | null): Finding {
  const name = `a ${part}: scene in the right pane on arrival`;
  if (!scene) return finding(name, false, 'the card shows no scene for its options (preview.options) and no page');
  if (!scene.inPane || !pane) return finding(name, false, 'the scene is under the options, not in the right pane');
  const ok = scene.top >= pane.top - TOLERANCE_PX && scene.top < pane.bottom;
  return finding(name, ok, `scene top ${r(scene.top)} px, visible pane ${r(pane.top)}..${r(pane.bottom)} px`);
}

/**
 * #595: a scene is drawn at real size: no picture inside it (img, svg) is drawn under 90% of its own width, and the scene is
 * not wider than its frame (nothing cut). A screen drawn small is a thumbnail, and he cannot judge sizes on it.
 */
export const REAL_SIZE = 0.9;
export function sceneRealSize(part: string, scene: { scaled: Array<{ tag: string; natural: number; drawn: number }>; documentWidth: number; frameWidth: number }): Finding {
  const small = scene.scaled.filter(item => item.natural > 0 && item.drawn / item.natural < REAL_SIZE);
  const cut = scene.documentWidth > scene.frameWidth + TOLERANCE_PX;
  const detail = [
    small.length ? `${small.length} picture${small.length === 1 ? '' : 's'} drawn small, for example <${small[0].tag}> ${r(small[0].natural)} px wide drawn at ${r(small[0].drawn)} px (${Math.round(100 * small[0].drawn / small[0].natural)}%)` : `${scene.scaled.length} picture${scene.scaled.length === 1 ? '' : 's'} at scale 1 or more`,
    cut ? `the scene is ${r(scene.documentWidth)} px wide in a ${r(scene.frameWidth)} px frame: its right part is cut` : `scene ${r(scene.documentWidth)} px in a ${r(scene.frameWidth)} px frame`,
  ].join('; ');
  return finding(`f ${part}: scene at real size`, !small.length && !cut, detail);
}

/** A fact: each button on one line. */
export function factLines(buttons: Array<{ label: string; lines: number; visible: boolean }>): Finding {
  const bad = buttons.filter(button => !button.visible || button.lines !== 1).map(button => `"${button.label}" ${button.visible ? `${button.lines} lines` : 'not visible'}`);
  return finding('fact: buttons visible, one line each', !bad.length, bad.length ? bad.join('; ') : `${buttons.length} buttons, one line each`);
}

export function parseSizes(text: string): Array<{ width: number; height: number }> {
  return text.split(',').map(item => {
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(item.trim());
    if (!m) throw Error(`--sizes wants WIDTHxHEIGHT, comma separated (for example 1291x1133,1440x900); got "${item}".`);
    return { width: Number(m[1]), height: Number(m[2]) };
  });
}

export const DEFAULT_SIZES = '1291x1133,1440x900,1780x1100';

export function formatLine(tag: string, f: Finding): string {
  return `${f.level === 'pass' ? 'PASS' : f.level === 'warn' ? 'WARN' : 'FAIL'} ${tag} ${f.check}: ${f.detail}`;
}

export function summary(findings: Finding[]): { passed: number; warned: number; failed: number; line: string } {
  const failed = findings.filter(f => f.level === 'fail').length, warned = findings.filter(f => f.level === 'warn').length;
  const passed = findings.length - failed - warned;
  return { passed, warned, failed, line: `${failed ? 'FAILED' : 'PASSED'}: ${passed} passed, ${warned} warning${warned === 1 ? '' : 's'}, ${failed} failed, ${findings.length} checks` };
}
