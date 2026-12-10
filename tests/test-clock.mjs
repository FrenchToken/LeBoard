/*
 * #418, tests only: a fixed clock for a test's child processes, so no test depends on the hour it runs at.
 * node --import ./tests/test-clock.mjs --import tsx <script>, with MASTER_BOARD_TEST_CLOCK set to JSON:
 *   { "at": "<ISO>" }                                   the clock starts at `at` and runs at normal speed;
 *   { "at": "<ISO>", "then": { "when": "<path>", "at": "<ISO>" } }
 *                                                       once the file `when` exists, it jumps to `then.at` and runs on.
 * Production code never loads this file and never reads the variable.
 */
import { existsSync } from 'node:fs';

const config = JSON.parse(process.env.MASTER_BOARD_TEST_CLOCK ?? 'null');
if (config) {
  const Real = Date, realNow = Real.now.bind(Real), start = realNow(), base = Real.parse(config.at);
  let jumped = null;
  const now = () => {
    if (config.then && jumped === null && existsSync(config.then.when)) jumped = { at: Real.parse(config.then.at), from: realNow() };
    return jumped ? jumped.at + (realNow() - jumped.from) : base + (realNow() - start);
  };
  class TestDate extends Real {
    constructor(...args) { if (args.length === 0) super(now()); else super(...args); }
    static now() { return now(); }
  }
  globalThis.Date = TestDate;
}
