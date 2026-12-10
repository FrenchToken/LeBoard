import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { agentSkillDirs, checkSkills, expandHome, skillHint, skillsAllowFor, skillsLine, DEFAULT_SKILLS_HOME, type SkillsReport } from '../scripts/skills-home.mjs';
import { PersonalAgentError } from './personal-agent-runtime';
import type { BoardConfig } from './config';
import type { SkillsStatus } from '../shared/skills-check';

/*
 * #378: the skills check at Board start and before each Board-run role turn.
 * One result is kept for 60 s, so a turn costs nothing. Unconfigured (tests, demo): no check.
 */
export interface SkillsGuardOptions {
  home: string; skillsHome: string; allow: string[];
  agents?: { agent: string; dir: string }[]; now?: () => number; ttlMs?: number;
}

export function skillsGuardOptions(config: Pick<BoardConfig, 'skillsHome' | 'skillsAllow'>, home: string): SkillsGuardOptions {
  return { home, skillsHome: expandHome(config.skillsHome ?? DEFAULT_SKILLS_HOME, home), allow: skillsAllowFor(config) };
}

export class SkillsGuard {
  private options: SkillsGuardOptions | null = null;
  private cached: { at: number; report: SkillsReport } | null = null;
  private pending: Promise<SkillsReport> | null = null;
  configure(options: SkillsGuardOptions | null) { this.options = options; this.cached = null; this.pending = null; }
  get configured() { return this.options !== null; }
  async report(force = false): Promise<SkillsReport | null> {
    const options = this.options;
    if (!options) return null;
    const now = (options.now ?? Date.now)();
    if (!force && this.cached && now - this.cached.at < (options.ttlMs ?? 60_000)) return this.cached.report;
    if (this.pending) return this.pending;
    const run = checkSkills({ home: options.home, skillsHome: options.skillsHome, allow: options.allow, agents: options.agents ?? agentSkillDirs(options.home) });
    this.pending = run;
    try {
      const report = await run;
      if (this.options === options) this.cached = { at: now, report };
      return report;
    } finally { if (this.pending === run) this.pending = null; }
  }
  async status(force = false): Promise<SkillsStatus> {
    const report = await this.report(force);
    if (!report) return { state: 'off', line: 'Skills: the check is off.', counts: {}, failures: [], twins: [] };
    return { state: !report.homeExists ? 'off' : report.ok ? 'ok' : 'failing', line: skillsLine(report), counts: report.counts,
      failures: report.failures.map(r => ({ name: r.name, agent: r.agent, code: r.code! })), twins: report.twins };
  }
  /** A failing skill stops the turn with its code and a one-line hint. No home: nothing to check. */
  async assertReady(): Promise<void> {
    const report = await this.report();
    if (!report || !report.homeExists || report.ok) return;
    const first = report.failures[0], more = report.failures.length - 1;
    const hint = skillHint(first) + (more > 0 ? ` ${more} more.` : '') + ' Run npm run skills:check.';
    throw new PersonalAgentError(first.code!, 409, { exitCode: null, signal: null, lastErrorLine: hint, limitReached: null });
  }
}

export const skillsGuard = new SkillsGuard();

/**
 * Isolated per-tenant skills check: inspects ONLY `<tenantDir>/skills` and never touches host
 * `~/.claude/skills`, `~/.agents/skills`, or `~/Regie/skills`.
 */
export async function tenantSkillsStatus(tenantDir: string): Promise<SkillsStatus> {
  const skillsDir = join(tenantDir, 'skills');
  if (!existsSync(skillsDir)) {
    return { state: 'off', line: 'Skills: workspace skills folder is empty.', counts: { Workspace: 0 }, failures: [], twins: [] };
  }
  let rootReal: string;
  try {
    rootReal = realpathSync(skillsDir);
  } catch {
    return { state: 'off', line: 'Skills: workspace skills folder is unavailable.', counts: { Workspace: 0 }, failures: [], twins: [] };
  }

  const failures: { name: string; agent: string; code: string }[] = [];
  let validCount = 0;
  try {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = join(skillsDir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        try {
          const resolved = realpathSync(fullPath);
          const rel = relative(rootReal, resolved);
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
            failures.push({ name: entry.name, agent: 'Workspace', code: 'SKILL_OUTSIDE_HOME' });
            continue;
          }
        } catch {
          failures.push({ name: entry.name, agent: 'Workspace', code: 'SKILL_MISSING' });
          continue;
        }
      }
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue;
      if (existsSync(join(fullPath, 'SKILL.md'))) {
        validCount++;
      } else {
        failures.push({ name: entry.name, agent: 'Workspace', code: 'SKILL_MISSING' });
      }
    }
  } catch {
    return { state: 'off', line: 'Skills: could not read workspace skills.', counts: { Workspace: 0 }, failures: [], twins: [] };
  }

  if (failures.length > 0) {
    return {
      state: 'failing',
      line: `Skills: ${failures.length} workspace skill issue(s) (${validCount} ready).`,
      counts: { Workspace: validCount },
      failures,
      twins: [],
    };
  }
  return {
    state: 'ok',
    line: `Skills: ${validCount} workspace skill${validCount === 1 ? '' : 's'} ready.`,
    counts: { Workspace: validCount },
    failures: [],
    twins: [],
  };
}
