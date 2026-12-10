import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';

/** #511: under `node --test` (NODE_TEST_CONTEXT is set in its child processes), a default location is refused. */
export function underNodeTest(env = process.env) {
  return Boolean(env.NODE_TEST_CONTEXT);
}

const real = path => { try { return realpathSync(path); } catch { return resolve(path); } };
const inside = (path, parent) => path === parent || path.startsWith(parent + sep);

/**
 * Throws TEST_DEFAULT_LOCATION when a test run resolves a data folder without an explicit choice
 * and the folder is not inside the OS temp folder. A temp checkout (a test's own root) is allowed.
 */
export function refuseDefaultLocationInTest(location, env = process.env, temp = tmpdir()) {
  if (!underNodeTest(env)) return;
  const target = existsSync(location) ? real(location) : resolve(location);
  if (inside(target, real(temp)) || inside(target, resolve(temp))) return;
  const error = new Error(`A test must not use the default data location (${location}). Set MASTER_BOARD_DATA_DIR to a temp folder.`);
  error.code = 'TEST_DEFAULT_LOCATION';
  throw error;
}
