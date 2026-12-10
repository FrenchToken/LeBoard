import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentSkillDirs, skillsHomeFor } from '../scripts/skills-home.mjs';
import type { SkillReceipt } from '../shared/skill-stage';
import type { Runtime } from './config';
import { MAX_SKILL_CHARS } from './scheduled-reader-policy';

export type { SkillReceipt } from '../shared/skill-stage';

export const SKILL_NOT_LOADED = 'skill not loaded' as const;
const SKILL_TOO_LONG = 'skill-too-long' as const;
const JSON_VOIX_GUIDANCE = 'Use short, plain sentences in prose fields. Use concrete terms and define technical terms when needed. Follow the stage schema for the output.';
const BOARD_SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const VALID_SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/i;

export interface LoadedSkill {
  skill: string;
  loaded: boolean;
  text: string;
  sha256: string | null;
  path: string | null;
  chars: number;
  receipt: SkillReceipt;
}

export type SkillStageRuntime = Pick<Runtime, 'home'> & { config?: Runtime['config'] };

/**
 * Candidate SKILL.md paths in priority order:
 * 1. Skills home (config.skillsHome or ~/Regie/skills): skills/, board/, private/, or root
 * 2. Agent skill dirs (~/.claude/skills, ~/.agents/skills symlinks)
 * 3. Configured learning root (<learningRoot>/skills)
 * 4. Board repository skills directory
 */
export function skillCandidates(runtime: SkillStageRuntime, name: string): string[] {
  if (!VALID_SKILL_NAME.test(name)) return [];
  const home = runtime.home;
  const { path: skillsHome } = skillsHomeFor(runtime.config, home);
  const learningRoot = resolve(runtime.config?.personal?.learningRoot ?? join(home, 'Regie', 'learning'));
  const raw = [
    join(skillsHome, 'skills', name, 'SKILL.md'),
    join(skillsHome, 'board', name, 'SKILL.md'),
    join(skillsHome, 'private', name, 'SKILL.md'),
    join(skillsHome, name, 'SKILL.md'),
    ...agentSkillDirs(home).map(({ dir }) => join(dir, name, 'SKILL.md')),
    join(learningRoot, 'skills', name, 'SKILL.md'),
    join(BOARD_SKILLS_DIR, name, 'SKILL.md'),
  ];
  return [...new Set(raw)];
}

function refusedSkill(skill: string, status: typeof SKILL_NOT_LOADED | typeof SKILL_TOO_LONG, path: string | null = null): LoadedSkill {
  return { skill, loaded: false, text: '', sha256: null, path, chars: 0, receipt: { skill, loaded: false, status, sha256: null, path } };
}

export async function loadSkillStage(runtime: SkillStageRuntime, name: string, { format }: { format?: 'json' } = {}): Promise<LoadedSkill> {
  for (const candidate of skillCandidates(runtime, name)) {
    try {
      // UTF-8 needs at most three bytes per UTF-16 code unit. One extra byte guarantees overflow.
      const stream = createReadStream(candidate, { encoding: 'utf8', end: MAX_SKILL_CHARS * 3 });
      let source = '';
      for await (const chunk of stream) source += chunk;
      const resolvedPath = await realpath(candidate).catch(() => candidate);
      if (source.length > MAX_SKILL_CHARS) return refusedSkill(name, SKILL_TOO_LONG, resolvedPath);
      const sha256 = createHash('sha256').update(source, 'utf8').digest('hex');
      const text = name === 'voix' && format === 'json' ? JSON_VOIX_GUIDANCE : source;
      return {
        skill: name,
        loaded: true,
        text,
        sha256,
        path: resolvedPath,
        chars: text.length,
        receipt: { skill: name, loaded: true, status: 'loaded', sha256, path: resolvedPath },
      };
    } catch {
      // Try next location.
    }
  }
  return refusedSkill(name, SKILL_NOT_LOADED);
}

/** Placeholder values for renderPipelinePrompt ({{skillSha}} and {{skill}}). */
export function skillPromptValues(skill?: LoadedSkill | null): { skillSha: string; skill: string } {
  if (skill?.loaded && skill.sha256) return { skillSha: skill.sha256, skill: skill.text };
  return { skillSha: 'not-loaded', skill: SKILL_NOT_LOADED };
}
