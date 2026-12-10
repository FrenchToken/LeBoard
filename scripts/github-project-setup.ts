// One-time setup of the "La Régie" GitHub Project v2: the Board lanes as Status options, the repository
// linked, every issue added in its Board lane, and config.json pointing at the project.
//   node --import tsx scripts/github-project-setup.ts            dry run: GET requests and GraphQL queries only, prints the plan
//   node --import tsx scripts/github-project-setup.ts --apply    prints the plan, then sends the writes and updates config.json
// Options: --data-dir <Board data directory> (default: the Board's own), --title <project title> (default "La Régie").
// Idempotent: a second run plans only what is still missing. Restart the Board service after --apply.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { ConfigSchema, configuredRepositories, resolveDataDirectory } from '../server/config';
import { runJson } from '../server/commands';
import { applySetup, describeSetup, planSetup, readSetup } from '../server/github-project-setup';
import { WORK_PROJECT_TITLE } from '../server/github-project-sync';

const { values } = parseArgs({ options: { apply: { type: 'boolean' }, 'data-dir': { type: 'string' }, title: { type: 'string' } } });
const apply = values.apply === true;
const dataDir = resolveDataDirectory(process.cwd(), false, values['data-dir'] ?? process.env.MASTER_BOARD_DATA_DIR);
const configPath = join(dataDir, 'config.json');
const raw = JSON.parse(readFileSync(configPath, 'utf8'));
const config = ConfigSchema.parse(raw);
if (!config.github) throw Error(`No github section in ${configPath}.`);

/** In a dry run, every command is checked: a write is refused before it leaves. */
const readOnly = async (command: string, args: string[]) => {
  if (command !== 'gh' || args[0] !== 'api') throw Error(`Dry run refused: ${command} ${args[0]}`);
  const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
  const query = args.find(a => a.startsWith('query=')) ?? '';
  if (method !== 'GET' || /^query=\s*mutation/.test(query) || (args[1] !== 'graphql' && args.some(a => a === '-f' || a === '-F')))
    throw Error('Dry run refused a write.');
  return runJson(command, args);
};

// Board lanes, read without a lock: the database stays the service's.
const rows = new Map<string, string>();
const dbPath = join(dataDir, 'board.sqlite');
if (existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_ticket_status'").get();
    if (table) for (const row of db.prepare('SELECT ticket_id, project_id, status FROM board_ticket_status').all() as any[])
      rows.set(`${row.ticket_id}\n${row.project_id}`, row.status);
  } finally { db.close(); }
}

const title = values.title ?? WORK_PROJECT_TITLE;
const state = await readSetup(readOnly, { owner: config.github.owner, repositories: configuredRepositories(config), projectNumber: config.github.project, title });
const steps = planSetup(state, rows, config.github.project ?? null, title);
console.log(`Data directory: ${dataDir}`);
console.log(`Board lanes read: ${rows.size} row(s)`);
console.log(describeSetup(state, steps));
if (!apply) { console.log('\nDry run: nothing was written. Run again with --apply to apply this plan.'); process.exit(0); }
if (!steps.length) process.exit(0);
console.log('\nApplying…');
const number = await applySetup(runJson, state, steps, line => console.log(`  ${line}`));
if (steps.some(s => s.kind === 'config')) {
  const next = { ...raw, github: { ...raw.github, project: number } };
  ConfigSchema.parse(next);
  writeFileSync(`${configPath}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${configPath}.tmp`, configPath);
  console.log(`  config.json: github.project = ${number}`);
}
console.log('\nDone. Restart the Board service (npm run service:restart) so it reads the new project.');
