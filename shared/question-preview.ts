 
export type DrawKind = 'server' | 'database' | 'cloud' | 'screen' | 'file' | 'job' | 'queue' | 'person' | 'agent' | 'code';
export type DrawStatus = 'ok' | 'blocked' | 'off';
/** A real part of the system: a server, a database, a file, a person. Keep its id across scenes: it stays in place. */
export interface DrawNode { id: string; kind: DrawKind; label: string; value?: string; status?: DrawStatus }
/** What goes from one part to another. `blocked` draws it refused; `off` draws it faint. */
export interface DrawEdge { from: string; to: string; label?: string; status?: DrawStatus }
export interface CardDraw { nodes: DrawNode[]; edges?: DrawEdge[] }
export interface CardScene {
  /** One line about this scene. */
  caption?: string;
  /** The drawing: the system as it is in this scene. The Board lays it out and shows what changes against today. */
  draw?: CardDraw;
  /** A small static picture of a screen. It runs in a sandbox: no script, no network. */
  html?: string;
  /** Height of the picture in pixels. */
  height?: number;
  /** What happens next, in order, after this choice. */
  steps?: string[];
  /** A few numbers worth seeing, beside the drawing. */
  rows?: { name: string; value: string }[];
}
export interface CardPreview { today: CardScene; options: Record<string, CardScene> }

interface SceneLike { html?: unknown; draw?: unknown }
interface FigureLike extends SceneLike { type?: string; when?: string }
interface InlineOptionLike { id: string; label?: string; previewHtml?: unknown }
export interface ScenedPart { id: string; options?: InlineOptionLike[]; preview?: { options?: Record<string, SceneLike> }; visualHtml?: unknown; context?: readonly FigureLike[] }
export interface ScenedDoc { options?: InlineOptionLike[]; parts?: ScenedPart[]; preview?: { options?: Record<string, SceneLike> }; visualHtml?: unknown; context?: readonly FigureLike[] }

const hasHtml = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/**
 * Normalizes card-level `visualHtml` and per-option `previewHtml` into a unified `CardPreview` so `CardScenePanel`
 * renders it at scale 1 and morphs smoothly between options without requiring the verbose `preview: { today, options }` wrapper.
 */
export function inlineVisualPreview(source: {
  visualHtml?: string;
  visualCaption?: string;
  visualHeight?: number;
  preview?: CardPreview;
  options?: readonly { id: string; label?: string; previewHtml?: string }[];
} | null | undefined): CardPreview | null {
  if (!source) return null;
  const optionHtmlEntries = (source.options ?? []).filter(opt => hasHtml(opt.previewHtml));
  const hasCardVisual = hasHtml(source.visualHtml);
  if (!hasCardVisual && optionHtmlEntries.length === 0) return source.preview ?? null;

  const baseToday: CardScene = source.preview?.today ? { ...source.preview.today } : {};
  if (hasCardVisual) {
    baseToday.html = source.visualHtml!.trim();
    if (source.visualCaption && !baseToday.caption) baseToday.caption = source.visualCaption;
    if (source.visualHeight && !baseToday.height) baseToday.height = source.visualHeight;
  } else if (!baseToday.html && !baseToday.draw && !baseToday.rows?.length && !baseToday.steps?.length) {
    // Only per-option previewHtml provided: start on the first option's HTML as baseline so the stage is never blank.
    baseToday.html = optionHtmlEntries[0]!.previewHtml!.trim();
    if (source.visualCaption) baseToday.caption = source.visualCaption;
    if (source.visualHeight) baseToday.height = source.visualHeight;
  }

  const mergedOptions: Record<string, CardScene> = { ...(source.preview?.options ?? {}) };
  for (const opt of optionHtmlEntries) {
    mergedOptions[opt.id] = {
      ...(mergedOptions[opt.id] ?? {}),
      html: opt.previewHtml!.trim(),
      ...(source.visualHeight && !mergedOptions[opt.id]?.height ? { height: source.visualHeight } : {}),
    };
  }
  return { today: baseToday, options: mergedOptions };
}

/**
 * #595: true when every option of every question of the card has its own scene on the card, so a page is optional: a
 * single question gives `preview.options[<option>]` or `option.previewHtml`, a part gives `part.preview.options[<option>]`
 * or `option.previewHtml`; a figure block with `when` ("<option>" on a single question, "<part>=<option>" or "<option>"
 * in a part's context) counts too. A screen ("ui") scene is `html` (a screen at real size in the right pane); a "system"
 * scene is `html` or `draw` (or card/part-level `visualHtml`).
 */
export function scenesPerOption(doc: ScenedDoc | null | undefined, ui: boolean): boolean {
  if (!doc) return false;
  const drawn = (scene: SceneLike | undefined) => !!scene && (hasHtml(scene.html) || !ui && !!scene.draw);
  const figure = (blocks: readonly FigureLike[] | undefined, partId: string | null, option: string) => (blocks ?? []).some(block => block.type === 'figure'
    && (block.when === option || partId !== null && block.when === `${partId}=${option}`) && drawn(block));
  const parts = (doc.parts ?? []).filter(part => part.options?.length);
  if (parts.length) {
    return parts.every(part => part.options!.every(option =>
      hasHtml(option.previewHtml)
      || (!ui && hasHtml(part.visualHtml))
      || drawn(part.preview?.options?.[option.id])
      || figure(part.context, part.id, option.id),
    ));
  }
  if (!doc.options?.length) return false;
  return doc.options.every(option =>
    hasHtml(option.previewHtml)
    || (!ui && hasHtml(doc.visualHtml))
    || drawn(doc.preview?.options?.[option.id])
    || figure(doc.context, null, option.id),
  );
}

/** The names whose value in this scene differs from today. */
export function changedRows(today: CardScene, scene: CardScene): Set<string> {
  const before = new Map((today.rows ?? []).map(row => [row.name, row.value]));
  return new Set((scene.rows ?? []).filter(row => before.get(row.name) !== row.value).map(row => row.name));
}

/** Left to right: a part's level sets x. `gapX` is between levels, `gapY` between parts of one level. */
export const FIGURE = { nodeWidth: 176, nodeHeight: 92, gapX: 56, gapY: 30, pad: 16 };
/** Top to bottom, for a narrow card: a part's level sets y. `gapX` is between parts of one level, `gapY` between levels. */
export const FIGURE_COLUMN = { nodeWidth: 140, nodeHeight: 92, gapX: 20, gapY: 44, pad: 12, gutter: 40 };
export type FigureDirection = 'row' | 'column';
export interface FigureLayout { width: number; height: number; at: Record<string, { x: number; y: number }>; nodes: string[]; edges: { key: string; from: string; to: string }[]; direction: FigureDirection; nodeWidth: number; nodeHeight: number; gutter: number }

/**
 * One place per part, across today and every option, so that changing option moves nothing: only what changes changes.
 * Parts go by what feeds them (left to right, or top to bottom on a narrow card), and each level keeps the order that
 * crosses the fewest arrows.
 */
export function figureLayout(draws: CardDraw[], direction: FigureDirection = 'row', maxAcross = Number.POSITIVE_INFINITY): FigureLayout {
  const nodes = [...new Set(draws.flatMap(draw => draw.nodes.map(node => node.id)))];
  const edges = new Map<string, { key: string; from: string; to: string }>();
  for (const draw of draws) for (const edge of draw.edges ?? []) if (nodes.includes(edge.from) && nodes.includes(edge.to) && edge.from !== edge.to) edges.set(`${edge.from}>${edge.to}`, { key: `${edge.from}>${edge.to}`, from: edge.from, to: edge.to });
  const list = [...edges.values()];
  const depth = new Map(nodes.map(id => [id, 0]));
  // Longest path, bounded so a loop cannot run for ever.
  // An arrow back to an earlier part (a loop) does not push anything further.
  const seen = new Set<string>(), walking = new Set<string>(), back = new Set<string>();
  const walk = (id: string) => {
    seen.add(id); walking.add(id);
    for (const edge of list.filter(item => item.from === id)) {
      if (walking.has(edge.to)) back.add(edge.key); else if (!seen.has(edge.to)) walk(edge.to);
    }
    walking.delete(id);
  };
  for (const id of nodes) if (!seen.has(id)) walk(id);
  const forward = list.filter(edge => !back.has(edge.key));
  for (let round = 0; round < nodes.length; round += 1) for (const edge of forward) depth.set(edge.to, Math.max(depth.get(edge.to)!, depth.get(edge.from)! + 1));
  const levels: string[][] = [];
  for (const id of nodes) (levels[depth.get(id)!] ??= []).push(id);
  const filled = levels.filter(Boolean);
  const order = new Map<string, number>();
  filled.forEach(level => {
    const score = (id: string) => { const from = list.filter(edge => edge.to === id).map(edge => order.get(edge.from)).filter((v): v is number => v !== undefined); return from.length ? from.reduce((a, b) => a + b, 0) / from.length : Number.MAX_SAFE_INTEGER; };
    const first = new Map(level.map((id, i) => [id, i]));
    level.sort((a, b) => (score(a) === score(b) ? first.get(a)! - first.get(b)! : score(a) - score(b)));
    level.forEach((id, i) => order.set(id, i));
  });
  if (direction === 'row') {
    const widest = Math.max(1, ...filled.map(level => level.length));
    const height = FIGURE.pad * 2 + widest * FIGURE.nodeHeight + (widest - 1) * FIGURE.gapY;
    const at: FigureLayout['at'] = {};
    filled.forEach((level, step) => level.forEach((id, i) => {
      const used = level.length * FIGURE.nodeHeight + (level.length - 1) * FIGURE.gapY;
      at[id] = { x: FIGURE.pad + step * (FIGURE.nodeWidth + FIGURE.gapX), y: (height - used) / 2 + i * (FIGURE.nodeHeight + FIGURE.gapY) };
    }));
    return { width: FIGURE.pad * 2 + filled.length * FIGURE.nodeWidth + (filled.length - 1) * FIGURE.gapX, height, at, nodes, edges: list, direction, nodeWidth: FIGURE.nodeWidth, nodeHeight: FIGURE.nodeHeight, gutter: 0 };
  }
  // Top to bottom. A level wider than the card stacks its parts, one per row, instead of shrinking the text.
  const C = FIGURE_COLUMN;
  const rowsOf = filled.flatMap(level => level.length > Math.max(1, maxAcross) ? level.map(id => [id]) : [level]);
  const rowIndex = new Map(rowsOf.flatMap((ids, i) => ids.map(id => [id, i] as const)));
  // An arrow that skips a row goes round the left side, through a gutter, so it never crosses a part.
  const gutter = list.some(edge => rowIndex.get(edge.to)! !== rowIndex.get(edge.from)! + 1) ? C.gutter : 0;
  const widest = Math.max(1, ...rowsOf.map(ids => ids.length));
  const inner = widest * C.nodeWidth + (widest - 1) * C.gapX;
  const at: FigureLayout['at'] = {};
  rowsOf.forEach((ids, r) => ids.forEach((id, i) => {
    const used = ids.length * C.nodeWidth + (ids.length - 1) * C.gapX;
    at[id] = { x: C.pad + gutter + (inner - used) / 2 + i * (C.nodeWidth + C.gapX), y: C.pad + r * (C.nodeHeight + C.gapY) };
  }));
  return { width: C.pad * 2 + gutter + inner, height: C.pad * 2 + rowsOf.length * C.nodeHeight + (rowsOf.length - 1) * C.gapY, at, nodes, edges: list, direction, nodeWidth: C.nodeWidth, nodeHeight: C.nodeHeight, gutter };
}
