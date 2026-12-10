import topicList from './artifact-topics.json';
import { boardSettings, type LearningAxesConfig } from './board-settings';

export const LENSES = ['work', 'learning', 'resources'] as const;
export type Lens = typeof LENSES[number];
export const TOPICS = topicList;
/** The same eight axes as the learning radar, including axes with no pages. */
export const DOMAINS: {id:string;label:string}[] = [];
export function configureLibraryDomains(axes: LearningAxesConfig): void {
  DOMAINS.splice(0, DOMAINS.length, ...axes.axes.map(axis => ({id:axis.id,label:axis.label.en})));
}
export const NO_TOPIC = 'none';
export const NO_DOMAIN = 'none';
const byId = new Map(TOPICS.map(topic => [topic.id, topic]));
const aliases = new Map<string, string>(Object.entries({
  'agent-loop': 'loop', 'core:agent-loop': 'loop', 'agent-sandbox': 'sandbox', 'agents:sandboxing': 'sandbox',
  'agents:observability': 'telemetry', 'agents:multi-agent': 'multiagent', 'agents:prompts-tools': 'tools',
  'systems:kubernetes': 'k8s', 'systems:inference': 'inference', 'systems:gpu-kernels': 'gpu',
  'post-training:transformer': 'transformer',
}));
export const topicId = (id: string): string | null => byId.has(id) ? id : aliases.get(id) ?? null;
export const topicsOf = (ids: readonly string[]) => [...new Set(ids.flatMap(id => topicId(id) ?? []))];
export const domainsOf = (topics: readonly string[]) => [...new Set(topics.flatMap(id => byId.get(id)?.domain ?? []))];
export const topicLabel = (id: string) => byId.get(id)?.label ?? 'No topic yet';
const domainLabels: Record<string, string> = { harness: 'Harness', 'systems-design': 'System design', 'ml-systems': 'ML systems', 'hardware-economics': 'AI economics', architectures: 'Architectures', 'post-training': 'Post-training', evals: 'Evals', code: 'Code and debugging' };
export const domainLabel = (id: string) => domainLabels[id] ?? DOMAINS.find(domain => domain.id === id)?.label ?? 'No domain yet';
export const projectLabel = (id: string) => boardSettings().projects?.find(project => project.id === id)?.label ?? id;

/** Lint only: old publishers keep working during the taxonomy transition. */
export function topicWarnings(ids: readonly string[]): string[] {
  const warnings = ids.filter(id => !topicId(id)).map(id => `Unknown topic: ${id}. Choose a topic from the shared list.`);
  if (!topicsOf(ids).length) warnings.push('No topic yet. Choose one to three topics from the shared list.');
  else if (topicsOf(ids).length > 3) warnings.push('Choose at most three topics from the shared list.');
  return warnings;
}

export interface LibraryCreator { provider: 'claude' | 'codex' | 'gemini'; sessionId: string }
export interface LibraryLead extends LibraryCreator { label?: string }
export interface LibraryFacets {
  private: boolean;
  lenses: Lens[];
  topics: string[];
  domains: string[];
  project: string | null;
  /**
   * #443: the Board config project the page was published under, `learning` included (which `project` drops so that
   * learning pages stay out of the Work lens); null for `none` and for a private page. The Library tree files by it.
   */
  shelfProject?: string | null;
  purpose: string | null;
  origin: 'work' | 'external' | null;
  lead: LibraryLead | null;
}
export interface LibraryFilters {
  lens?: Lens | 'all';
  domain?: string;
  topic?: string;
  project?: string;
  lead?: string;
  creator?: string;
  type?: string;
  /** #193: a local project id. Only the pages it links. */
  localProject?: string;
}

/** A lens is a view. The page's words never decide where it appears. */
export function lensesOf(entry: { project: string | null; purpose: string | null; private?: boolean; external?: boolean; origin?: string | null }): Set<Lens> {
  const result = new Set<Lens>();
  if (entry.private || entry.project === 'career') return result;
  if (entry.project && entry.project !== 'none' && entry.project !== 'learning') result.add('work');
  if (entry.purpose === 'teach' || entry.purpose === 'consolidate') result.add('learning');
  if (entry.external || entry.origin === 'external') result.add('resources');
  return result;
}

export function libraryType(entry: { pullRequests: unknown[]; reason: string; kind: string }): string {
  return entry.pullRequests.length || entry.reason === 'pr-explainer' ? 'pr' : entry.reason === 'work-notes' ? 'notes' : entry.kind;
}
export function matchesLibrary(entry: LibraryFacets & { creator: LibraryCreator | null; pullRequests: unknown[]; reason: string; kind: string; localProjects?: { id: string }[] }, filters: LibraryFilters): boolean {
  if (entry.private) return false;
  return (!filters.lens || filters.lens === 'all' || entry.lenses.includes(filters.lens))
    && (!filters.project || entry.project === filters.project)
    && (!filters.topic || (filters.topic === NO_TOPIC ? !entry.topics.length : entry.topics.includes(filters.topic)))
    && (!filters.domain || (filters.domain === NO_DOMAIN ? !entry.domains.length : entry.domains.includes(filters.domain)))
    && (!filters.lead || (entry.lead ?? entry.creator)?.sessionId === filters.lead)
    && (!filters.creator || entry.creator?.sessionId === filters.creator)
    && (!filters.type || libraryType(entry) === filters.type)
    && (!filters.localProject || !!entry.localProjects?.some(project => project.id === filters.localProject));
}
