import { installCheckAtSource } from '../server/install-guard';
import { loadRuntime } from '../server/config';

/*
 * #418: the job check `service:install` and `service:restart` run, at the source (the data folder and the Codex
 * automations), with this checkout's code. It needs no answer from the running Board.
 * node --import tsx scripts/install-check.ts --data <data dir> --home <home> [--board-stopped]
 * --board-stopped: the service is not running (launchd); its own slots then hold nothing.
 * Prints the check as JSON on stdout. Any error exits non-zero: the caller refuses the install.
 */
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const dataDir = arg('--data'), home = arg('--home');
if (!dataDir || !home) { console.error('Usage: install-check.ts --data <dir> --home <dir>'); process.exit(2); }
try {
  // The Board's zone comes from its config (the data folder's config.json), never from this Mac's zone: one zone for
  // the check, the Board's scheduler and the workers.
  process.env.MASTER_BOARD_DATA_DIR = dataDir; process.env.MASTER_BOARD_DEMO = '0'; loadRuntime();
  process.stdout.write(JSON.stringify(installCheckAtSource({ dataDir, home, boardRunning: !process.argv.includes('--board-stopped') })) + '\n');
}
catch (error) { console.error(`INSTALL_CHECK_FAILED: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); }
