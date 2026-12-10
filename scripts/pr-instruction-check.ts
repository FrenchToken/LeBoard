import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

/**
 * #511: a pull request that changes an instruction text shows the exact words (skills/ticket/SKILL.md, Instruction changes).
 * An instruction is a skill, a rule file, a prompt, or a tool description. Messages that server code builds for an agent
 * are not listed here: no file name tells them apart from code (see the PR "Not built").
 */
const INSTRUCTION_FILES: RegExp[] = [
  /^skills\/.+\.md$/,
  /(^|\/)(AGENTS|CLAUDE)\.md$/,
  /^docs\/agent-[^/]+\.md$/,
  /^server\/prompts\/.+\.md$/,
  /^scripts\/(board-tools|ticket-question|human-input)\.mjs$/,
  /^scripts\/(?!install-)[a-z-]+-tools\.mjs$/,
];
export const isInstructionFile = (path: string): boolean => INSTRUCTION_FILES.some(pattern => pattern.test(path));

 
const QUOTE = String.raw`(?:«[^»\n]{12,}»|"[^"\n]{12,}"|“[^”\n]{12,}”)`;
const OWNER_QUOTE = new RegExp(
  String.raw`\b(?:[Oo]wner|Owner)(?:'s)?[^«"“\n:]{0,25}:\s*${QUOTE}`
  + String.raw`|\b[Hh]is (?:words|note)[^«"“\n]{0,25}[(:]\s*${QUOTE}`
  + String.raw`|\b(?:[Hh]e|[Oo]wner|Owner) (?:said|asked for|answered|wrote)\s+(?:a card\s+)?${QUOTE}`,
);
export const hasOwnerQuote = (line: string): boolean => OWNER_QUOTE.test(line);

/** Warnings (never failures): each ADDED line of an instruction file in the diff that quotes the owner. */
export function ownerQuoteWarnings(diff: string): string[] {
  const out: string[] = []; let path = ''; let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    const header = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (header) { path = header[2]; inHunk = false; continue; }
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (!inHunk || !line.startsWith('+') || !isInstructionFile(path)) continue;
    if (hasOwnerQuote(line.slice(1))) out.push(`${path}: an added line quotes the owner's raw words; state the rule in plain words instead: "${line.slice(1).trim().slice(0, 80)}"`);
  }
  return out;
}

const HEADING = /^[ \t]{0,3}(?:(#{1,6})[ \t]*\**[ \t]*|\*\*)Instruction changes\b/im;

/** The text of the « Instruction changes » section: up to the next heading of the same or a higher level. */
function sectionOf(body: string): string | null {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex(line => HEADING.test(line));
  if (start < 0) return null;
  const level = (lines[start].match(/^[ \t]{0,3}(#{1,6})/)?.[1].length) ?? 7;
  let fenced = false;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*```/.test(lines[i])) fenced = !fenced;
    const heading = !fenced && lines[i].match(/^[ \t]{0,3}(#{1,6})\s/);
    if (heading && heading[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mention = (path: string) => new RegExp(`(?<![\\w./-])${escape(path)}(?![\\w/-])`);

function entriesOf(section: string): Array<{ heading: string; text: string }> {
  const entries: Array<{ heading: string; text: string }> = []; let fenced = false;
  for (const line of section.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (!fenced && /^[ \t]{0,3}#{1,6}\s/.test(line)) entries.push({ heading: line, text: '' });
    else if (entries.length) entries[entries.length - 1].text += line + '\n';
  }
  return entries;
}

function fencedBlocks(text: string): string[][] {
  const blocks: string[][] = []; let current: string[] | null = null;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { if (current) { blocks.push(current); current = null; } else current = []; }
    else if (current) current.push(line);
  }
  return blocks;
}

/** Per file of a unified diff: the trimmed removed and added lines. */
export function diffLines(diff: string): Map<string, { removed: Set<string>; added: Set<string> }> {
  const out = new Map<string, { removed: Set<string>; added: Set<string> }>();
  let current: { removed: Set<string>; added: Set<string> } | null = null; let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    const header = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (header) { current = { removed: new Set(), added: new Set() }; out.set(header[2], current); inHunk = false; continue; }
    if (!current) continue;
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('-')) current.removed.add(line.slice(1).trim());
    else if (line.startsWith('+')) current.added.add(line.slice(1).trim());
  }
  return out;
}

const isDiffBlock = (block: string[]) => {
  const lines = block.filter(line => line.trim());
  return lines.some(line => /^[-+]/.test(line)) && lines.every(line => /^[-+@ ]/.test(line));
};

export function instructionFindings({ files, body, diff }: { files: Array<string | { path: string }>; body: string; diff?: string }): string[] {
  const changed = [...new Set(files.map(file => typeof file === 'string' ? file : file.path))].filter(isInstructionFile);
  if (changed.length === 0) return [];
  const section = sectionOf(body ?? '');
  if (section === null) return [`The PR changes ${changed.length} instruction file(s) (${changed.join(', ')}) and has no section "Instruction changes".`];
  const findings: string[] = [];
  // An entry is a sub-heading and its text. A file is shown by the entries whose heading names it;
  // without such a heading, by the text from its first mention to the next file's mention.
  const entries = entriesOf(section);
  const mentions = changed.map(path => ({ path, at: section.search(mention(path)) }));
  const starts = mentions.filter(item => item.at >= 0).map(item => item.at).sort((a, b) => a - b);
  for (const { path, at } of mentions) {
    if (at < 0) { findings.push(`${path}: changed, but not named in "Instruction changes".`); continue; }
    const byHeading = entries.filter(entry => mention(path).test(entry.heading)).map(entry => entry.heading + '\n' + entry.text);
    const next = starts.find(start => start > at) ?? section.length;
    const chunks = byHeading.length ? byHeading : [section.slice(at, next)];
    const shows = (chunk: string) => new RegExp(`${escape(path)}\\s*:\\s*no instruction text changed`, 'i').test(chunk)
      || /did not exist/i.test(chunk) || fencedBlocks(chunk).some(block => block.some(line => /^[-+]/.test(line)));
    if (!chunks.some(shows)) findings.push(`${path}: named, but no -/+ block, no "did not exist" and no "no instruction text changed".`);
  }
  if (diff !== undefined) {
    // Each -/+ line under the heading of a file is a removed (-) or added (+) line of that file in the PR diff.
    const lines = diffLines(diff);
    for (const entry of entries) {
      const named = [...lines.keys()].filter(path => mention(path).test(entry.heading));
      const candidates = named.length ? named : [...lines.keys()];
      for (const block of fencedBlocks(entry.text).filter(isDiffBlock)) for (const line of block) {
        if (!/^[-+]/.test(line) || /^(---|\+\+\+)\s/.test(line)) continue;
        const text = line.slice(1).trim();
        if (!text) continue;
        const kind = line[0] === '-' ? 'removed' : 'added';
        if (!candidates.some(path => lines.get(path)?.[kind].has(text))) findings.push(`${named.length ? named.join(', ') + ': n' : 'N'}ot the exact words of the diff: "${text.slice(0, 60)}"`);
      }
    }
  }
  return findings;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const number = process.argv.slice(2).find(arg => /^\d+$/.test(arg));
  if (!number) { console.error('Usage: npm run pr:check -- <pr number>'); process.exit(2); }
  const result = spawnSync('gh', ['pr', 'view', number, '-R', 'example/regie-private', '--json', 'files,body'], { encoding: 'utf8' });
  if (result.status !== 0) { console.error(`pr:check: gh failed: ${result.stderr.trim().split('\n')[0]}`); process.exit(2); }
  const pr = JSON.parse(result.stdout) as { files: Array<{ path: string }>; body: string };
  const shown = spawnSync('gh', ['pr', 'diff', number, '-R', 'example/regie-private'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (shown.status !== 0) { console.error(`pr:check: gh failed: ${shown.stderr.trim().split('\n')[0]}`); process.exit(2); }
  const findings = instructionFindings({ files: pr.files, body: pr.body, diff: shown.stdout });
  ownerQuoteWarnings(shown.stdout).forEach(line => console.log(`pr:check ${number}: WARNING ${line}`));
  if (findings.length === 0) console.log(`pr:check ${number}: no finding.`);
  else { findings.forEach(line => console.log(`pr:check ${number}: ${line}`)); process.exit(1); }
}
