import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { acquireHold, releaseHold } from '../server/install-hold';

/*
 * #418: the installer's hold, in the Board's database (server/install-hold.ts). Run by scripts/install-jobs.mjs:
 *   node --import tsx scripts/install-hold-cli.ts acquire --data <dir> --pid <installer pid> --action install [--force]
 *   node --import tsx scripts/install-hold-cli.ts release --data <dir> --token <token>
 * Prints one JSON line. Any error exits non-zero: the caller refuses (an install never goes on without its hold).
 */
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const [action] = process.argv.slice(2), data = arg('--data');
if (!data || !['acquire', 'release'].includes(action)) { console.error('Usage: install-hold-cli.ts acquire|release --data <dir> …'); process.exit(2); }
const db = new DatabaseSync(join(data, 'board.sqlite'));
try {
  db.exec('PRAGMA busy_timeout=15000');
  if (action === 'acquire') {
    const pid = Number(arg('--pid'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw Error('INSTALL_HOLD_PID_INVALID');
    process.stdout.write(JSON.stringify(acquireHold(db, { pid, action: arg('--action') ?? 'install', force: process.argv.includes('--force') })) + '\n');
  } else {
    const token = arg('--token'); if (!token) throw Error('INSTALL_HOLD_TOKEN_MISSING');
    process.stdout.write(JSON.stringify({ released: releaseHold(db, token) }) + '\n');
  }
} catch (error) { console.error(`INSTALL_HOLD_FAILED: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
finally { db.close(); }
