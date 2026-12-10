import type { BoardConfig } from './config';
import { DEFAULT_TODO_LABELS, type BoardDisplaySettings } from '../shared/board-settings';
import legacyAxes from '../shared/learning-axes.json';
import legacyDomains from '../src/config/knowledge-domains.json';
/** Existing configs retain their display behaviour; setup explicitly identifies new installations. */
export function legacyDisplayDefaults(config: BoardConfig): boolean {
  return config.defaultsProfile === 'legacy' || config.defaultsProfile !== 'new-user' && config.projects === undefined;
}
export function publicBoardSettings(config: BoardConfig): BoardDisplaySettings {
  const legacy = legacyDisplayDefaults(config);
  const projects = (config.projects ?? []).map(project => {
    if (!('catalogueTags' in project)) return project;
    const { catalogueTags: _tags, ...display } = project;
    return display;
  });
  return { owner: config.owner ?? (legacy ? 'Owner' : ''), timezone: config.timezone ?? (legacy ? 'Europe/Paris' : Intl.DateTimeFormat().resolvedOptions().timeZone), projects,
    learningAxes: config.learningAxes ?? (legacy ? legacyAxes : {version:1,axes:[],pendingSplit:[]}), knowledgeDomains: config.knowledgeDomains ?? (legacy ? legacyDomains : {version:1,concepts:{}}),
    todoLabels: [...config.todoLabels ?? DEFAULT_TODO_LABELS] };
}
