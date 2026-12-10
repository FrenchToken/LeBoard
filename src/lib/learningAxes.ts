import type { LearningSkill } from '../../shared/personal';
import type { Locale } from '../i18n/locale';
import { knownLevel } from './personal';


/*
 * The skill radar's eight axes, as a provisional display configuration
 * (agora 2026-10-25, rounds 8–9). The configuration only places skill IDs on
 * axes: levels, statuses, names and sources stay exactly as the API gives
 * them. An axis's value is the plain mean of the levels its skills have, as
 * the API gives them; a skill without a known level is left out of the mean,
 * never counted as zero, and an axis with no known level has no value. A
 * skill the configuration does not place, or a placed ID the API no longer
 * returns, is listed "to sort", never dropped. The Tutor's library tree
 * replaces this file once it owns the axes.
 */

export interface AxisLabel { fr: string; en: string }
export interface AxisDefinition { id: string; label: AxisLabel; skills: string[] }
/** Axes in display order; `pendingSplit` lists skills that cover several axes until the Tutor splits them. */
export interface AxisConfig { version: number; axes: AxisDefinition[]; pendingSplit: string[] }

export const learningAxes: AxisConfig = { version: 1, axes: [], pendingSplit: [] };

export const axisLabel = (label: AxisLabel, locale: Locale) => label[locale] || label.en || label.fr;

export type SkillPlace = { kind: 'axis'; axisId: string } | { kind: 'pending' } | { kind: 'unsorted' };

export interface AxisView {
  id: string;
  label: AxisLabel;
  /** 1-based, in display order: the radar's compact badges and the list share it. */
  number: number;
  /** Configured and returned by the API, in the configuration's order. The API's own objects, unchanged. */
  skills: LearningSkill[];
  /** With a known level, assessed or estimated: they make the axis's value. */
  known: LearningSkill[];
  /** Without a known level: outside the value, listed with the axis. */
  unknown: LearningSkill[];
  /** The mean of the known levels, unrounded; null when no skill of the axis has a known level. Never zero for unknown. */
  value: number | null;
  /** At least one known level is only estimated: the value is an estimate too. */
  estimated: boolean;
  /** IDs the configuration places here. None means no skill is defined for this axis yet. */
  configured: string[];
  /** Configured here but not returned by the API: reported to sort, never dropped. */
  missing: string[];
}

export interface MissingSkill { id: string; place: { kind: 'axis'; axisId: string } | { kind: 'pending' } }

export interface AxisProjection {
  version: number;
  axes: AxisView[];
  /** Some axis has a value and no level behind any axis value is assessed: the whole shape is an estimate. */
  allEstimated: boolean;
  /** Configured as waiting to be split and returned by the API. Never feeds an axis value. */
  pending: LearningSkill[];
  /** Returned by the API but placed nowhere by the configuration, in the API's order. Never feeds an axis value. */
  unsorted: LearningSkill[];
  /** Placed by the configuration but not returned by the API. */
  missing: MissingSkill[];
  placeOf: Map<string, SkillPlace>;
}

/** The plain mean of known levels, as the API gives them: no weight, no rounding, no clamping. */
const mean = (levels: number[]) => (levels.length ? levels.reduce((sum, level) => sum + level, 0) / levels.length : null);

/**
 * Groups the API's skills by the configured axes and gives each axis the mean
 * of its known levels. An ID configured twice counts at its first place only,
 * so one skill never feeds two axes.
 */
export function projectAxes(skills: LearningSkill[], config: AxisConfig = learningAxes): AxisProjection {
  const byId = new Map<string, LearningSkill>();
  for (const skill of skills) if (!byId.has(skill.id)) byId.set(skill.id, skill);
  const placeOf = new Map<string, SkillPlace>();
  const missing: MissingSkill[] = [];
  const configured = new Set<string>();
  const take = (id: string, place: MissingSkill['place']): LearningSkill | null => {
    if (configured.has(id)) return null;
    configured.add(id);
    const skill = byId.get(id);
    if (!skill) { missing.push({ id, place }); return null; }
    placeOf.set(id, place);
    return skill;
  };
  const axes = config.axes.map((axis, index): AxisView => {
    const before = missing.length;
    const list = axis.skills.flatMap(id => { const skill = take(id, { kind: 'axis', axisId: axis.id }); return skill ? [skill] : []; });
    const known = list.filter(skill => knownLevel(skill) !== null);
    return {
      id: axis.id, label: axis.label, number: index + 1, skills: list,
      known, unknown: list.filter(skill => knownLevel(skill) === null),
      value: mean(known.map(skill => knownLevel(skill)!)),
      estimated: known.some(skill => skill.assessment !== 'assessed'),
      configured: [...new Set(axis.skills)],
      missing: missing.slice(before).map(item => item.id),
    };
  });
  const pending = config.pendingSplit.flatMap(id => { const skill = take(id, { kind: 'pending' }); return skill ? [skill] : []; });
  const unsorted = [...byId.values()].filter(skill => !configured.has(skill.id));
  for (const skill of unsorted) placeOf.set(skill.id, { kind: 'unsorted' });
  const valued = axes.filter(axis => axis.value !== null);
  const allEstimated = valued.length > 0 && valued.every(axis => axis.known.every(skill => skill.assessment !== 'assessed'));
  return { version: config.version, axes, allEstimated, pending, unsorted, missing, placeOf };
}

/* ───────────── Radar geometry ───────────── */

export interface RadarFrame {
  cx: number; cy: number;
  /** Radius of the level-0 ring: a small hub, so a zero is a point of its own and zeros on two axes never meet at the centre. */
  r0: number;
  /** Radius of the top level ring. */
  R: number;
  pointRadius: number;
  /** The registry's scale (0–4). */
  scale: number;
}

export interface RadarLayout {
  /** Narrow: numbered badges at the spoke tips, names in the list below. */
  compact: boolean;
  width: number;
  height: number;
  frame: RadarFrame;
}

const HUB = 0.16;

/** The radar drawn at one pixel per unit for an available width, so its text keeps its CSS size. */
export function radarLayout(available: number, scale: number): RadarLayout {
  const width = Math.max(260, Math.round(available));
  const compact = width < 560;
  if (compact) {
    const R = width / 2 - 34;
    return { compact, width, height: width, frame: { cx: width / 2, cy: width / 2, R, r0: Math.round(R * HUB), pointRadius: 5, scale } };
  }
  const side = Math.min(150, Math.max(104, width * 0.2));
  const R = Math.min(190, width / 2 - side - 14);
  const pad = 70;
  return { compact, width, height: Math.round(2 * R + 2 * pad), frame: { cx: width / 2, cy: pad + R, R, r0: Math.round(R * HUB), pointRadius: 5.5, scale } };
}

/** A small radar with no labels, for a card (#264 Today card): the plate, the area and the points only. */
export function miniRadarLayout(available: number, scale: number): RadarLayout {
  const width = Math.max(72, Math.round(available));
  const R = width / 2 - 5;
  return { compact: true, width, height: width, frame: { cx: width / 2, cy: width / 2, R, r0: Math.round(R * HUB), pointRadius: 2.6, scale } };
}

/** Spoke `index` of `count`, clockwise from the top. */
export const axisAngle = (index: number, count: number) => -Math.PI / 2 + (2 * Math.PI * index) / count;

/** A level's distance from the centre along a spoke, clamped to the scale: a value outside the registry's range is never drawn past it. */
export const ringRadius = (frame: RadarFrame, level: number) =>
  frame.r0 + (frame.R - frame.r0) * Math.min(1, Math.max(0, level / frame.scale));

/** A level ring as a polygon through every spoke, so the area and its grid share straight edges. */
export function ringPoints(frame: RadarFrame, level: number, count: number): string {
  const r = ringRadius(frame, level);
  return Array.from({ length: count }, (_, i) => {
    const a = axisAngle(i, count);
    return `${(frame.cx + r * Math.cos(a)).toFixed(2)},${(frame.cy + r * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
}

export interface AxisPoint {
  axisId: string;
  index: number;
  value: number;
  estimated: boolean;
  x: number;
  y: number;
}

/** One point per axis with a value, on its spoke at that value. An axis without a value has none: not a zero. */
export function axisPoints(axes: AxisView[], frame: RadarFrame): AxisPoint[] {
  const count = axes.length;
  return axes.flatMap((axis, index) => {
    if (axis.value === null) return [];
    const a = axisAngle(index, count);
    const r = ringRadius(frame, axis.value);
    return [{ axisId: axis.id, index, value: axis.value, estimated: axis.estimated, x: frame.cx + r * Math.cos(a), y: frame.cy + r * Math.sin(a) }];
  });
}

/**
 * The area through the axis points in spoke order. An axis without a value is
 * skipped: its two neighbours join directly. Three points or more close an
 * area; two are a line; one or none draw no shape.
 */
/** How far from the centre the area's outline reaches along a ray: its farthest crossing, 0 when the ray meets none. */
function reach(points: AxisPoint[], frame: RadarFrame, angle: number): number {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const path = points.length > 2 ? [...points, points[0]] : points;
  let farthest = 0;
  for (let i = 0; i + 1 < path.length; i += 1) {
    const ax = path[i].x - frame.cx;
    const ay = path[i].y - frame.cy;
    const ex = path[i + 1].x - path[i].x;
    const ey = path[i + 1].y - path[i].y;
    const cross = dx * ey - dy * ex;
    if (Math.abs(cross) < 1e-9) continue;
    const along = (ax * ey - ay * ex) / cross;
    const at = (ax * dy - ay * dx) / cross;
    if (along >= 0 && at >= 0 && at <= 1) farthest = Math.max(farthest, along);
  }
  return farthest;
}

/**
 * Where the level numbers go: the middle of the sector the area reaches least
 * into, so the outline never runs through them. A fractional spoke index for
 * `axisAngle`; on a tie, the first sector clockwise from the top.
 */
export function tickSpoke(points: AxisPoint[], frame: RadarFrame, count: number): number {
  let best = 0;
  let least = Infinity;
  for (let i = 0; i < count; i += 1) {
    const r = reach(points, frame, axisAngle(i + 0.5, count));
    if (r < least - 0.5) { least = r; best = i; }
  }
  return best + 0.5;
}

export function areaPath(points: AxisPoint[]): string | null {
  if (points.length < 2) return null;
  const path = points.map((point, i) => `${i ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ');
  return points.length > 2 ? `${path} Z` : path;
}
