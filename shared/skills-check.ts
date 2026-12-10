/** #378: the skills check as the Board shows it. Names and codes only, never paths. */
export interface SkillsStatus {
  state: 'ok' | 'failing' | 'off';
  line: string;
  counts: Record<string, number>;
  failures: { name: string; agent: string; code: string }[];
  twins: string[];
}
