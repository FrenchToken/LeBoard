import { resolve } from 'node:path';

/*
 * #513: shared by the one-line command (scripts/page-preview.ts) and the bench script (scripts/e2e/page-preview-run.ts).
 * No Board data is read here.
 */

export const USAGE = [
  'Usage: node --import tsx scripts/page-preview.ts --file <abs.html> --out <dir> [--title T] [--widths 1440,900,390] [--themes light,dark] [--match-only]',
  '       node --import tsx scripts/page-preview.ts --document <abs.json> --out <dir> [--title T] [--widths ...] [--themes ...] [--match-only]',
  '',
  'Shows your own page in the Board\'s real reader frame, on a throw-away bench Board (empty temporary data folder, owner view, no network).',
  'Writes <width>-<theme>.png (Mac theme = Board theme), <width>-<theme>-mac-<other>.png (Mac in the other theme) and report.json into --out. It never touches the real Board, its data or the observer guard.',
  '  --file      absolute path of the HTML page.',
  '  --document  absolute path of the JSON you send to board_document publish (title, document, assets), or of the bare master-board.document/1 object. Use it instead of --file.',
  '  --out       folder for the captures and report.json (created).',
  '  --title     page title on the bench (default: Page preview).',
  '  --widths    comma list of widths in px (default 1440,900,390).',
  '  --themes    comma list of light, dark (default light,dark).',
  '  --match-only  skip the crossed captures: the Mac theme always equals the Board theme (default: both crossed settings are captured too).',
  '  --no-build  reuse the client build in .local/chat-bench-dist when there is one (else it builds, and says so).',
].join('\n');

export interface PreviewArgs { file: string | null; document: string | null; out: string; title: string; widths: number[]; themes: ('light' | 'dark')[]; noBuild: boolean; matchOnly: boolean; dist: string | null }

export class UsageError extends Error {}

/** Parses the command line. Paths are made absolute against `cwd`. Throws UsageError with the reason. */
export function parseArgs(argv: string[], cwd = process.cwd()): PreviewArgs {
  const known = new Set(['--file', '--document', '--out', '--title', '--widths', '--themes', '--dist']);
  const values = new Map<string, string>();
  let noBuild = false, matchOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (name === '--no-build') { noBuild = true; continue; }
    if (name === '--match-only') { matchOnly = true; continue; }
    if (!known.has(name)) throw new UsageError(`Unknown argument ${name}.`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${name} needs a value.`);
    values.set(name, value); i += 1;
  }
  const file = values.get('--file') ?? null, document = values.get('--document') ?? null, out = values.get('--out');
  if (!file === !document) throw new UsageError('Give exactly one of --file and --document.');
  if (!out) throw new UsageError('--out is required.');
  const path = (value: string) => resolve(cwd, value);
  const widths = (values.get('--widths') ?? '1440,900,390').split(',').map(Number);
  if (!widths.length || widths.some(width => !Number.isInteger(width) || width < 280 || width > 3000)) throw new UsageError('--widths is a comma list of whole numbers from 280 to 3000.');
  const themes = (values.get('--themes') ?? 'light,dark').split(',');
  if (!themes.length || themes.some(theme => theme !== 'light' && theme !== 'dark')) throw new UsageError('--themes is a comma list of light and dark.');
  return { file: file && path(file), document: document && path(document), out: path(out), title: values.get('--title') ?? 'Page preview', widths, themes: themes as ('light' | 'dark')[], noBuild, matchOnly, dist: values.get('--dist') ?? null };
}

/**
 * The command runs only under the chat bench launcher: a temporary home that is not the real one, no jobs, a data
 * folder that is that temporary home. Throws with the reason, never reads anything.
 */
export function assertBench(env: NodeJS.ProcessEnv) {
  const home = env.CHAT_BENCH_HOME;
  if (!home) throw Error('Refused: not running under the bench (CHAT_BENCH_HOME is not set). Run scripts/page-preview.ts.');
  if (env.HOME !== home) throw Error('Refused: HOME is not the bench home.');
  if (env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Refused: MASTER_BOARD_NO_JOBS is not 1.');
  if (!env.MASTER_BOARD_DATA_DIR || env.MASTER_BOARD_DATA_DIR !== home) throw Error('Refused: the data folder is not the bench home.');
  // The launcher makes this folder with mkdtemp in the system temporary folder. A real data folder never looks like it.
  if (!/^\/(?:private\/)?(?:var\/folders|tmp)\/(?:.*\/)?mb-chat-bench-[^/]+$/.test(home) || /Application Support|\/\.claude|\/\.codex/.test(home)) throw Error('Refused: the data folder is not a temporary bench folder.');
  return home;
}
