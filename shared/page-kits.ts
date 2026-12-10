import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * The page kit (visual standard, agora ACCORD 30/10). A page names a kit with
 * `<script data-board-kit="figure@1"></script>`; the Board replaces that marker
 * with the kit's bundle when it serves the page. Each kit version is a folder
 * under shared/kits/ that never changes once released: a fix is a new version.
 * A published revision pins the bundle's sha256, and the Board serves exactly
 * those bytes, whatever kit is installed later.
 */

export const KIT_MARKER = /<script\s+data-board-kit="([a-z][a-z0-9-]*@\d+)"\s*>\s*<\/script>/gi;
const KITS_DIR = fileURLToPath(new URL('./kits/', import.meta.url));
/** Files of a kit, in bundle order: CSS first, then scripts. */
const ORDER = ['tokens.css', 'figure.css', 'reading.css', 'figure.js', 'charts.js', 'reading.js'];

export interface KitBundle { name: string; sha256: string; html: string }

export function kitBundle(name: string, dir = KITS_DIR): KitBundle | null {
  const folder = join(dir, name);
  if (!/^[a-z][a-z0-9-]*@\d+$/.test(name) || !existsSync(folder)) return null;
  const files = readdirSync(folder).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const html = files.map(file => {
    const text = readFileSync(join(folder, file), 'utf8');
    if (file.endsWith('.css')) return `<style data-board-kit-part="${name}/${file}">\n${text}\n</style>`;
    if (file.endsWith('.js')) return `<script data-board-kit-part="${name}/${file}">\n${text.replace(/<\/script/gi, '<\\/script')}\n</script>`;
    return '';
  }).join('\n');
  return { name, sha256: createHash('sha256').update(html).digest('hex'), html };
}

/** The kits a page names, in order of first use. */
export function kitNames(html: string): string[] {
  return [...new Set([...html.matchAll(KIT_MARKER)].map(match => match[1].toLowerCase()))];
}

/** Replace each marker by its bundle; a marker with no bundle stays as it is (an empty script). */
export function injectKits(html: string, bundles: Map<string, string>): string {
  return html.replace(KIT_MARKER, (whole, name: string) => bundles.get(name.toLowerCase()) ?? whole);
}
