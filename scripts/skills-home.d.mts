export type SkillCode = 'SKILL_MISSING' | 'SKILL_OUTSIDE_HOME' | 'SKILL_GENERIC';
export interface SkillRow { name: string; agent: string; resolves: string; status: 'ok' | 'public twin' | 'allowed' | SkillCode; code?: SkillCode }
export interface SkillsReport {
  homeExists: boolean; ok: boolean; rows: SkillRow[]; failures: SkillRow[];
  counts: Record<string, number>; absent: string[]; allowed: number; twins: string[];
}
export interface SkillsConfig { skillsHome?: string; skillsAllow?: string[] }
export const DEFAULT_SKILLS_HOME: string;
export const DEFAULT_SKILLS_ALLOW: string[];
export const MAX_SKILL_CHARS: number;
export const SKILL_CODES: SkillCode[];
export interface OversizedSkill { name: string; resolves: string; chars: number; maxChars: number }
export function expandHome(path: string, home: string): string;
export function skillsHomeFor(config: SkillsConfig | undefined, home: string): { path: string; exists: boolean };
export function skillsAllowFor(config: SkillsConfig | undefined): string[];
export function agentSkillDirs(home: string): { agent: string; dir: string }[];
export function checkSkills(options: { home: string; skillsHome: string; allow?: string[]; agents?: { agent: string; dir: string }[] }): Promise<SkillsReport>;
export function skillHint(row: SkillRow): string;
export function skillsLine(report: SkillsReport): string;
export function skillsTable(report: SkillsReport): string;
export function boardSkillInHome(skillsHome: string, name: string): string | null;
export function findOversizedSkills(options: { skillsHome: string; rows: SkillRow[]; maxChars?: number }): Promise<OversizedSkill[]>;
