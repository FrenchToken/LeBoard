import { publicBoardSettings } from './board-display-settings';
import { setBoardSettings, TODO_LABEL_PATTERN } from '../shared/board-settings';
import { readFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, join, isAbsolute } from 'node:path';
import { z } from 'zod';
import { ClaudeSettingsSchema } from './model-settings';
import { BlockWakeConfigSchema } from './calendar-block-wake';
import { refuseDefaultLocationInTest } from '../scripts/test-location-guard.mjs';

const repositoryName = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const GithubConfigSchema = z.object({
  owner: z.string().regex(/^[\w-]+$/), project: z.number().int().positive().optional(), repository: repositoryName,
  repositories: z.array(repositoryName).max(10).optional(),
}).strict().superRefine((github, context) => {
  const seen = new Set<string>();
  for (const repository of [github.repository, ...github.repositories ?? []]) {
    // Short refs also identify catalogue entries. Keep them unambiguous across configured repositories.
    const name = repository.split('/')[1]?.toLowerCase();
    if (!name) continue; // The repository format validator reports malformed names.
    if (seen.has(name)) context.addIssue({ code: 'custom', message: 'Configured repositories must have distinct names.' });
    seen.add(name);
  }
});

export const TimezoneSchema = z.string().min(1).refine(value => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}, 'Use an IANA time zone.');
const projectId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const projectPattern = z.string().min(1).max(1000).refine(value => {
  try { new RegExp(value, 'i'); return true; } catch { return false; }
}, 'Invalid project pattern.');
const ProjectSchema = z.union([z.string().trim().min(1).max(120).transform(id => ({ id })), z.object({
  id: projectId, label: z.string().trim().min(1).max(120).optional(),
  paths: z.array(z.string().min(1)).max(100).optional(), repositories: z.array(repositoryName).max(100).optional(),
  private: z.boolean().optional(), noteOwner: projectId.optional(),
  area: z.enum(['work', 'business', 'personal', 'learning', 'media']).nullable().optional(),
  canvasPathPatterns: z.array(projectPattern).max(100).optional(),
  canvasLabel: z.string().min(1).max(120).optional(), shortLabel: z.string().min(1).max(120).optional(),
  pathPatterns: z.array(projectPattern).max(100).optional(),
  repositoryPatterns: z.array(projectPattern).max(100).optional(),
  links: z.array(z.object({ pattern: projectPattern, topics: z.array(z.string()).optional() }).strict()).max(100).optional(),
  noteOwnerNames: z.object({ en: z.string().min(1), fr: z.string().min(1) }).strict().optional(),
  managerNames: z.array(z.string().min(1)).max(100).optional(), noteSpaces: z.array(z.string()).max(100).optional(),
  catalogueTags: z.record(z.string(), z.object({ prefixLength: z.number().int().positive().optional(), topics: z.array(z.string()), purpose: z.string() }).strict()).optional(),
}).strict()]);
const AxesSchema = z.object({ version: z.number().int().positive(), axes: z.array(z.object({
  id: projectId, label: z.object({en:z.string(),fr:z.string()}), skills:z.array(z.string()),
})), pendingSplit:z.array(z.string()) });
const DomainsSchema = z.object({ version:z.number().int().positive(), concepts:z.record(z.string(),z.object({home:projectId,linked:z.array(projectId).optional()})) });
export const ConfigSchema = z.object({
  owner: z.string().trim().min(1).max(120).optional(),
  language: z.enum(['en', 'fr']).optional(),
  defaultsProfile: z.enum(['new-user', 'legacy']).optional(),
  timezone: TimezoneSchema.optional(),
  projects: z.array(ProjectSchema).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length, 'Project IDs must be unique.').optional(),
  learningAxes: AxesSchema.optional(),
  knowledgeDomains: DomainsSchema.optional(),
  /** #337: the labels his to-dos can carry (lower-case words). Absent: the generic default (DEFAULT_TODO_LABELS). */
  todoLabels: z.array(z.string().regex(TODO_LABEL_PATTERN, 'A to-do label is one lower-case word.')).min(1).max(30)
    .refine(items => new Set(items).size === items.length, 'To-do labels must be unique.').optional(),
  github: GithubConfigSchema.optional(),
  /** #378: the one folder every agent loads its skills from. Default: ~/Regie/skills. Absent folder: the check is off. */
  skillsHome: z.string().min(1).optional(),
  /** #378: skills-folder entries that are not the owner's (app-managed or external packs). `synced` is always allowed. */
  skillsAllow: z.array(z.string().regex(/^[^/\\.][^/\\]*$/, 'A skill name, not a path.')).max(100).optional(),
  sessionRoots: z.array(z.string().min(1)).default([]),
  trackedSessions: z.array(z.string().regex(/^(claude|codex):[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i)).max(100).optional(),
  bridge: z.object({ command: z.string().min(1), serverUrl: z.string().url(), writesEnabled: z.boolean().default(false) }).strict().optional(),
  personal: z.object({ learningRoot: z.string().min(1).optional(), memoryRoot: z.string().min(1).optional(), learningMap: z.string().min(1).optional(),
    /** #465: the wiki, a git folder of Markdown entries. Default: <learningRoot>/knowledge/wiki. */
    wikiRoot: z.string().min(1).optional(),
    /** One JSON file per workflow (agora 2026-10-29). Default: <learningRoot>/workflows. */
    workflowRegistry: z.string().min(1).optional(),
    agentSettings:z.object({coach:ClaudeSettingsSchema.optional(),tutor:ClaudeSettingsSchema.optional(),editor:ClaudeSettingsSchema.optional()}).strict().optional(),
    agentsEnabled:z.boolean().optional(),
    /** The Tutor's nightly review block (#158). Default on with the Tutor, at 23:00 Paris. `firstUseDay` starts the 5-item first week by hand. */
    nightBlock:z.object({enabled:z.boolean().optional(),time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),firstUseDay:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}).strict().optional(),
    /** #607: the Skills editor's evening review of his feedback (default on, 23:30 Paris). */
    feedbackReview:z.object({enabled:z.boolean().optional(),time:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional()}).strict().optional(),
    /** #343: wake the Coach when a work block ends. Track words are private: set them here, never in the repo. Default: see BLOCK_WAKE_DEFAULTS. */
    calendarBlockWake:BlockWakeConfigSchema.optional(),
    /** Roles that keep one persistent native process reachable by SendMessage. Absent or empty: one process per turn. */
    liveRoles:z.array(z.enum(['coach','tutor','editor'])).max(3).optional(),reader:z.object({enabled:z.boolean().optional(),sourceRoot:z.string().min(1).optional(),since:z.string().datetime({offset:true}).optional(),maxBudgetPerDay:z.number().positive().max(100).optional(),maxCallsPerDay:z.number().int().min(1).max(1000).optional(),maxTokensPerDay:z.number().int().min(1000).max(20_000_000).optional()}).strict().optional() }).strict().optional(),
}).strict();
export type BoardConfig = z.infer<typeof ConfigSchema>;
/** The existing repository remains first; the optional list adds repositories. */
export function configuredRepositories(config: BoardConfig): string[] {
  return config.github ? [config.github.repository, ...config.github.repositories ?? []] : [];
}
export interface Runtime {
  config: BoardConfig;
  dataDir: string;
  home: string;
  demo: boolean;
  port: number;
  /** True when instantiated for an isolated multi-user tenant workspace. */
  tenant?: boolean;
}

/** Explicit personal roots always win, including existing installations. */
export function configuredLearningRoot(runtime: Pick<Runtime, 'config' | 'home'>): string {
  return resolve(runtime.config.personal?.learningRoot ?? join(runtime.home, 'Regie', 'learning'));
}
export function configuredMemoryRoot(runtime: Pick<Runtime, 'config' | 'home'>): string {
  return resolve(runtime.config.personal?.memoryRoot ?? join(runtime.home, 'Regie', 'memory'));
}
/** #465: the wiki folder; an explicit `personal.wikiRoot` wins. */
export function configuredWikiRoot(runtime: Pick<Runtime, 'config' | 'home'>): string {
  return runtime.config.personal?.wikiRoot ? resolve(runtime.config.personal.wikiRoot) : join(configuredLearningRoot(runtime), 'knowledge', 'wiki');
}
export function configuredTimezone(config: BoardConfig): string {
  return config.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function isLoopbackUrl(value: string): boolean {
  try { const u = new URL(value); return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && !u.username && !u.password; }
  catch { return false; }
}

export function resolveDataDirectory(cwd: string, demo: boolean, override?: string): string {
  if (override) return resolve(cwd, override);
  if (demo) return resolve(cwd, '.local/demo');
  refuseDefaultLocationInTest(resolve(cwd, '.local')); // Before the pointer file is read: a test never reads a default location.
  const location = defaultDataDirectory(cwd);
  refuseDefaultLocationInTest(location); // #511: a test never falls back to a default location.
  return location;
}
function defaultDataDirectory(cwd: string): string {
  try {
    const pointer = JSON.parse(readFileSync(join(cwd, '.local/service-data.json'), 'utf8'));
    if (typeof pointer.directory !== 'string' || !isAbsolute(pointer.directory)) throw new Error('Invalid data directory');
    return pointer.directory;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Emplacement des données de service invalide. Consultez .local/service-data.json.');
    return resolve(cwd, '.local');
  }
}

export function loadRuntime(): Runtime {
  const demo = process.env.MASTER_BOARD_DEMO === '1';
  const dataDir = resolveDataDirectory(process.cwd(), demo, process.env.MASTER_BOARD_DATA_DIR);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  let config: BoardConfig = newUserConfig();
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
    const parsed = ConfigSchema.parse(raw);
    config = Object.keys(raw).length === 0 || parsed.defaultsProfile === 'new-user' ? { ...newUserConfig(), ...parsed } : parsed;
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Configuration locale invalide. Consultez .local/config.json.'); }
  if (config.bridge && !isLoopbackUrl(config.bridge.serverUrl)) throw new Error('Le pont doit utiliser un relais HTTP local.');
  setBoardSettings(publicBoardSettings(config));
  return { config, dataDir, home: homedir(), demo, port: Number(process.env.PORT ?? 47831) };
}

/** Setup uses these keys for a fresh installation; old config files keep their compatibility defaults. */
export function newUserConfig(): BoardConfig {
  return { sessionRoots: [], defaultsProfile: 'new-user', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    projects: [], learningAxes: {version:1,axes:[],pendingSplit:[]}, knowledgeDomains: {version:1,concepts:{}} };
}
