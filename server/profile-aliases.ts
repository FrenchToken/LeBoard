import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Other ids of the profile document. A Board that kept its profile under another id lists that id in the local file
 * `profile-aliases.json` (a JSON array of ids, next to `private-words.json`). The Board reads the first id of
 * `[PROFILE_DOCUMENT_ID, ...aliases]` that exists, so the document keeps working and its old links keep opening.
 * Nothing is renamed or copied. The code names no alias: a new Board has no file and no alias.
 */
export const profileAliasesPath = (home: string) => join(home, 'Library/Application Support/Master Board/profile-aliases.json');
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function readProfileAliases(home: string): string[] {
  try {
    const path = profileAliasesPath(home);
    if (statSync(path).size > 4096) return [];
    const list = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && ID.test(id)).slice(0, 5) : [];
  } catch { return []; }
}
