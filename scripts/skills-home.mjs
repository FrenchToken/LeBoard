import { existsSync, statSync } from 'node:fs';
import { lstat, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/*
 * The skills home (#378): one folder that every agent loads its skills from.
 * Each entry of the Claude and Codex skills folders must resolve, through a link
 * that lands in the home, to a SKILL.md. Async fs only: the Board runs this check.
 */

export const DEFAULT_SKILLS_HOME = '~/Regie/skills';
/** Entries the agents' own apps manage. The config adds more with `skillsAllow`. */
export const DEFAULT_SKILLS_ALLOW = ['synced'];
/** Mirrors server/scheduled-reader-policy.ts MAX_SKILL_CHARS so skills:check flags bloated SKILL.md files early. */
export const MAX_SKILL_CHARS = 16_000;
export const SKILL_CODES = ['SKILL_MISSING', 'SKILL_OUTSIDE_HOME', 'SKILL_GENERIC'];
const GENERIC = /(?:^|[/\\])templates[/\\](?:learning[/\\])?skills(?:[/\\]|$)/;
const MAX_HOPS = 32;

export function expandHome(path, home) {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return resolve(home, path);
}
/** The configured home, or the default one. `exists` is false on a fresh public install. */
export function skillsHomeFor(config, home) {
  const path = expandHome(config?.skillsHome ?? DEFAULT_SKILLS_HOME, home);
  let exists = false;
  try { exists = statSync(path).isDirectory(); } catch { exists = false; }
  return { path, exists };
}
export function skillsAllowFor(config) {
  return [...new Set([...DEFAULT_SKILLS_ALLOW, ...(config?.skillsAllow ?? [])])];
}
export function agentSkillDirs(home) {
  return [{ agent: 'Claude', dir: join(home, '.claude/skills') }, { agent: 'Codex', dir: join(home, '.agents/skills') }];
}
const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
const isGeneric = path => GENERIC.test(path);
async function info(path) { try { return await lstat(path); } catch { return null; } }
async function hasSkill(dir) { try { return (await stat(join(dir, 'SKILL.md'))).isFile(); } catch { return false; } }

/** Packs installed by the public skills CLI list themselves in this lock file. They are external, not the owner's. */
async function lockedPacks(home) {
  try {
    const lock = JSON.parse(await readFile(join(home, '.agents/.skill-lock.json'), 'utf8'));
    return lock && typeof lock.skills === 'object' && lock.skills ? Object.keys(lock.skills) : [];
  } catch { return []; }
}

/** Follow the link chain one hop at a time. Stops at the first hop that lands in the home. */
async function hops(entry, roots) {
  const seen = [];
  let current = entry;
  for (let i = 0; i < MAX_HOPS; i++) {
    let target;
    try { target = await readlink(current); } catch { break; }
    const next = isAbsolute(target) ? target : resolve(dirname(current), target);
    seen.push(next);
    if (roots.some(root => inside(next, root))) return { seen, landed: next };
    if (!(await info(next))?.isSymbolicLink()) break;
    current = next;
  }
  return { seen, landed: null };
}

/**
 * Check every entry of both agents' skills folders.
 * Rows: { name, agent, resolves, status, code? }. status is 'ok', 'public twin', 'allowed' or a code.
 */
export async function checkSkills({ home, skillsHome, allow = DEFAULT_SKILLS_ALLOW, agents = agentSkillDirs(home) }) {
  const roots = [skillsHome];
  try { const real = await realpath(skillsHome); if (real !== skillsHome) roots.push(real); } catch { /* no home */ }
  const homeExists = roots.length > 1 || !!(await info(skillsHome))?.isDirectory();
  const allowed = new Set([...allow, ...await lockedPacks(home)]);
  let parts = [];
  try {
    parts = (await readdir(skillsHome, { withFileTypes: true }))
      .filter(d => !d.name.startsWith('.') && d.name !== 'node_modules' && (d.isDirectory() || d.isSymbolicLink()))
      .map(d => d.name).sort();
  } catch { parts = []; }
  const show = path => {
    for (const root of roots) if (inside(path, root)) return `<home>/${relative(root, path).split(sep).join('/')}`;
    return inside(path, home) ? `~/${relative(home, path).split(sep).join('/')}` : path;
  };
  const rows = [], absent = [];
  for (const { agent, dir } of agents) {
    let names;
    try { names = (await readdir(dir)).filter(name => !name.startsWith('.')).sort(); }
    catch { absent.push(agent); continue; }
    for (const name of names) {
      const entry = join(dir, name), own = await info(entry);
      const row = { name, agent, resolves: show(entry), status: 'ok' };
      if (!own) { row.status = row.code = 'SKILL_MISSING'; rows.push(row); continue; }
      let real = null;
      try { real = await realpath(entry); } catch { real = null; }
      if (allowed.has(name)) { row.status = 'allowed'; row.resolves = show(real ?? entry); rows.push(row); continue; }
      if (own.isSymbolicLink()) {
        const chain = await hops(entry, roots);
        row.resolves = show(chain.landed ?? real ?? chain.seen.at(-1) ?? entry);
        if ([...chain.seen, real ?? ''].some(isGeneric)) row.code = 'SKILL_GENERIC';
        else if (!real || !(await hasSkill(real))) row.code = 'SKILL_MISSING';
        else if (!chain.landed) row.code = 'SKILL_OUTSIDE_HOME';
        else {
          // The same name in the public part and another part: listed, reconciled later, never failed.
          const twins = [];
          for (const other of parts) if (await hasSkill(join(skillsHome, other, name))) twins.push(other);
          if (twins.length > 1 && twins.includes('skills')) row.status = 'public twin';
        }
      } else if (own.isDirectory()) {
        row.resolves = show(entry);
        row.code = roots.some(root => inside(real ?? entry, root)) ? (await hasSkill(entry) ? undefined : 'SKILL_MISSING') : 'SKILL_OUTSIDE_HOME';
      } else row.code = 'SKILL_MISSING';
      if (row.code) row.status = row.code;
      else delete row.code;
      rows.push(row);
    }
  }
  const failures = rows.filter(row => row.code);
  const counts = {};
  for (const { agent } of agents) if (!absent.includes(agent)) counts[agent] = rows.filter(r => r.agent === agent && (r.status === 'ok' || r.status === 'public twin')).length;
  return { homeExists, ok: homeExists && failures.length === 0, rows, failures, counts, absent,
    allowed: rows.filter(r => r.status === 'allowed').length, twins: [...new Set(rows.filter(r => r.status === 'public twin').map(r => r.name))] };
}

export function skillHint(row) {
  if (row.code === 'SKILL_GENERIC') return `${row.name} (${row.agent}) points to a generic Board template. Link it to its copy in the skills home.`;
  if (row.code === 'SKILL_OUTSIDE_HOME') return `${row.name} (${row.agent}) is not in the skills home. Move it there, or add it to skillsAllow.`;
  return `${row.name} (${row.agent}) has no SKILL.md behind it. Fix or remove the entry.`;
}

/** One line for the Board log and the Workflows page. */
export function skillsLine(report) {
  if (!report.homeExists) return 'Optional skills check off: no skills folder configured.';
  if (report.failures.length) {
    const named = report.failures.map(r => `${r.name} (${r.agent}, ${r.code})`).join(', ');
    return `Skills: ${report.failures.length} failing: ${named}.`;
  }
  const agents = Object.entries(report.counts).map(([agent, n]) => `${n} for ${agent}`).join(', ');
  return `Skills: ${agents}, all from the home.`;
}

export function skillsTable(report) {
  const head = ['Name', 'Agent', 'Resolves to', 'Status'];
  const body = report.rows.map(r => [r.name, r.agent, r.resolves, r.status]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(row => row[i].length)));
  const line = cells => '| ' + cells.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
  return [line(head), '|' + widths.map(w => '-'.repeat(w + 2)).join('|') + '|', ...body.map(line)].join('\n');
}

/** Installer helper: the Board skill's copy in the home, when the home has a `board` part that holds it. */
export function boardSkillInHome(skillsHome, name) {
  const path = join(skillsHome, 'board', name);
  return existsSync(join(path, 'SKILL.md')) ? path : null;
}

/** Check SKILL.md character length for passing home skills against MAX_SKILL_CHARS. */
export async function findOversizedSkills({ skillsHome, rows, maxChars = MAX_SKILL_CHARS }) {
  const seen = new Set();
  const oversized = [];
  for (const row of rows) {
    if (row.status !== 'ok' && row.status !== 'public twin') continue;
    if (!row.resolves.startsWith('<home>/') || seen.has(row.resolves)) continue;
    seen.add(row.resolves);
    const skillPath = join(skillsHome, row.resolves.slice('<home>/'.length), 'SKILL.md');
    try {
      const chars = (await readFile(skillPath, 'utf8')).length;
      if (chars > maxChars) oversized.push({ name: row.name, resolves: row.resolves, chars, maxChars });
    } catch { /* unreadable SKILL.md is already caught by checkSkills */ }
  }
  return oversized;
}
