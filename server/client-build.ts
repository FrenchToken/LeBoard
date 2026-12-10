import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Read the identifier emitted with the browser bundle, never a source checkout's git HEAD. */
export function clientBuildId(dist = 'dist'): string {
  try {
    const { buildId } = JSON.parse(readFileSync(join(dist, 'build.json'), 'utf8'));
    if (typeof buildId === 'string' && /^[\w.-]{1,128}$/.test(buildId)) return buildId;
  } catch { /* Development and API-only tests have no bundle. */ }
  return 'development';
}
