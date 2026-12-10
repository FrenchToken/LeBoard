#!/usr/bin/env node
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { boardPaths } from './config-paths.mjs';
import { checkSkills, expandHome, findOversizedSkills, MAX_SKILL_CHARS, skillsAllowFor, skillsLine, skillsTable, DEFAULT_SKILLS_HOME } from './skills-home.mjs';

/*
 * npm run skills:check [-- --allow name,name]: read-only. Prints one row per entry of the
 * Claude and Codex skills folders, then one line. Exit 1 when a skill fails, the home is absent,
 * or any home SKILL.md exceeds MAX_SKILL_CHARS (16,000 characters).
 */
export async function main(argv = process.argv.slice(2), home = homedir()) {
  const { config } = boardPaths(home);
  const at = argv.indexOf('--allow');
  const extra = at >= 0 ? (argv[at + 1] ?? '').split(',').map(s => s.trim()).filter(Boolean) : [];
  const skillsHome = expandHome(config.skillsHome ?? DEFAULT_SKILLS_HOME, home);
  const report = await checkSkills({ home, skillsHome, allow: [...skillsAllowFor(config), ...extra] });
  const oversized = report.homeExists ? await findOversizedSkills({ skillsHome, rows: report.rows, maxChars: MAX_SKILL_CHARS }) : [];
  if (report.rows.length) console.log(skillsTable(report));
  if (report.twins.length) console.log(`Public twins (listed, not failed): ${report.twins.join(', ')}.`);
  if (report.absent.length) console.log(`No skills folder for: ${report.absent.join(', ')}.`);
  if (oversized.length) {
    const listed = oversized.map(item => `${item.name} (${item.chars} > ${item.maxChars} chars)`).join(', ');
    console.log(`Oversized SKILL.md (SKILL_TOO_LONG): ${listed}.`);
  }
  console.log(skillsLine(report));
  return report.ok && oversized.length === 0 ? 0 : 1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
