// Filing facts for Artifacts: what each entry answers, its space, subject, ticket, tier and what replaced it.
// The facts file lives outside the repository: it holds private names. Counts only are printed here, never a title.
//   node --import tsx scripts/catalogue-facts.ts import FACTS.json      writes the facts with source "migration"
//   node --import tsx scripts/catalogue-facts.ts clear --source migration
// FACTS: [{"key":"page:sandbox-sizes","answers":"Which sandbox sizes fit a node?","space":"work","ticketRef":"atlas_app#946","tier":"main"}]
// A value Owner chose is never overwritten. Deleting every row returns everything to rule-based filing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadRuntime } from '../server/config';
import { CatalogueFacts, FactKeySchema, FactValuesSchema } from '../server/catalogue-facts';
import { PageStore } from '../server/page-store';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { source: { type: 'string' } } });
const usage = 'Usage: catalogue-facts.ts import FACTS.json | clear --source migration';
const runtime = loadRuntime();
const db = new DatabaseSync(join(runtime.dataDir, 'board.sqlite'));
db.exec('PRAGMA busy_timeout=5000');
const facts = new CatalogueFacts(db);
if (positionals[0] === 'import' && positionals[1]) {
  const rows = z.array(FactValuesSchema.extend({ key: FactKeySchema })).parse(JSON.parse(readFileSync(positionals[1], 'utf8')));
  const hasDocuments = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='artifacts'").get() !== undefined;
  const known = new Set([...new PageStore(runtime.dataDir).list().map(page => `page:${page.id}`), ...(hasDocuments ? db.prepare('SELECT id FROM artifacts').all() as { id: string }[] : []).map(row => `artifact:${row.id}`)]);
  let unknown = 0;
  for (const { key, ...fact } of rows) {
    if (!known.has(key)) unknown += 1;
    facts.merge(key, { ...fact, source: 'migration' });
  }
  console.log(JSON.stringify({ written: rows.length, withoutEntry: unknown }));
} else if (positionals[0] === 'clear' && values.source === 'migration') {
  console.log(JSON.stringify({ changed: facts.clear('migration') }));
} else {
  console.error(usage);
  process.exitCode = 2;
}
db.close();
