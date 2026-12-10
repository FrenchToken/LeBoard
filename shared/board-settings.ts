/** Public display settings. Native identities and stored author kinds do not change. */
export interface BoardProject {
  id: string;
  label?: string;
  paths?: string[];
  repositories?: string[];
  private?: boolean;
  /** #209: the project's default area. Without it: Learning for the learning owner, Work otherwise. */
  area?: 'work' | 'business' | 'personal' | 'learning' | 'media' | null;
  canvasLabel?: string;
  canvasPathPatterns?: string[];
  shortLabel?: string;
  pathPatterns?: string[];
  repositoryPatterns?: string[];
  links?: { pattern: string; topics?: string[] }[];
  noteOwner?: string;
  noteOwnerNames?: { en: string; fr: string };
  managerNames?: string[];
  noteSpaces?: string[];
}
export interface LearningAxesConfig {
  version: number;
  axes: { id: string; label: { en: string; fr: string }; skills: string[] }[];
  pendingSplit: string[];
}
export interface KnowledgeDomainsConfig {
  version: number;
  concepts: Record<string, { home: string; linked?: string[] }>;
}
export interface BoardDisplaySettings {
  owner: string;
  timezone: string;
  /** No configured projects means no inferred company defaults. */
  projects: BoardProject[] | null;
  learningAxes?: LearningAxesConfig;
  knowledgeDomains?: KnowledgeDomainsConfig;
  /**
   * #337: the labels a to-do can carry, from the local config's `todoLabels` (data dir `config.json`). Absent: the
   * generic default below. The owner's own words stay in his local config, never in the repository.
   */
  todoLabels?: string[];
}
/** #337: the generic label set the repository ships. A local config's `todoLabels` replaces it. */
export const DEFAULT_TODO_LABELS: readonly string[] = ['network', 'learning', 'project', 'admin', 'board'];
/** #337: one label: a lower-case word (letters with accents, digits, `-`), 1 to 32 characters. */
export const TODO_LABEL_PATTERN = /^[\p{Ll}\p{Lo}\p{N}][\p{Ll}\p{Lo}\p{N}-]{0,31}$/u;
let display: BoardDisplaySettings = { owner: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, projects: null };
export const boardSettings = () => display;
export const boardTimezone = () => display.timezone;
export const ownerName = (fallback = 'You') => display.owner || fallback;
/** #337: the configured to-do labels, in their configured order. */
export const todoLabels = (): readonly string[] => display.todoLabels?.length ? display.todoLabels : DEFAULT_TODO_LABELS;
export function setBoardSettings(settings: BoardDisplaySettings): void { display = settings; }
