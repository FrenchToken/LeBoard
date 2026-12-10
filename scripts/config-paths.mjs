import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { refuseDefaultLocationInTest, underNodeTest } from './test-location-guard.mjs';

// Read-only counterpart of server/config.ts for Node and Python helpers.
export function boardPaths(home = homedir(), cwd = process.cwd()) {
  // #511: the data folder is resolved, and guarded in a test, only when `dataDir` is read. Reading `learningRoot`
  // (ticket-question.mjs does it at import) reads config.json but never asks for the data folder.
  let located;
  const locate = () => {
    if (located) return located;
    // Under the test runner, with no explicit folder, no file of a default location is read: no pointer, no config.json.
    if (underNodeTest() && !process.env.MASTER_BOARD_DATA_DIR) return (located = { dataDir: resolve(cwd, '.local'), explicit: false, config: {} });
    let dataDir = process.env.MASTER_BOARD_DATA_DIR;
    if (!dataDir) {
      try { dataDir = JSON.parse(readFileSync(join(cwd, '.local/service-data.json'), 'utf8')).directory; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const explicit = Boolean(process.env.MASTER_BOARD_DATA_DIR);
    dataDir = resolve(cwd, dataDir ?? '.local');
    let config = {};
    try { config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return (located = { dataDir, explicit, config });
  };
  return {
    home,
    get dataDir() { const { dataDir, explicit } = locate(); if (!explicit) refuseDefaultLocationInTest(dataDir); return dataDir; },
    get config() { return locate().config; },
    get learningRoot() { return resolve(locate().config.personal?.learningRoot ?? join(home, 'Regie/learning')); },
    get memoryRoot() { return resolve(locate().config.personal?.memoryRoot ?? join(home, 'Regie/memory')); },
  };
}
