import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { emptyPrivateWords, type PrivateWords } from '../shared/private-text';

const entries = z.array(z.string().trim().min(1).max(200)).max(500);
export const PrivateWordsSchema = z.object({ words: entries, phrases: entries, allow: entries }).strict();
// Patterns (regular expression sources, flags `iu`) live in their own file, written only by the install migration. The settings
// route never reads or writes them, and an older runtime with a strict schema never sees them.
const patternList = z.array(z.string().trim().min(1).max(4000).refine(source => { try { new RegExp(source, 'iu'); return true; } catch { return false; } }, 'PRIVATE_PATTERNS_INVALID')).max(50);
export const PrivatePatternsSchema = z.object({ patterns: patternList }).strict();
export const privatePatternsPath = (home: string) => join(home, 'Library/Application Support/Master Board/private-patterns.json');
export const privateWordsPath = (home: string) => join(home, 'Library/Application Support/Master Board/private-words.json');

/** One file outside the checkout. Reads do not create it. Invalid edits retain the last valid rules. */
export class PrivateWordsFile {
  readonly path: string;
  readonly patternsPath: string;
  private patterns: string[] = [];
  private patternsStamp = '';
  private rules = emptyPrivateWords();
  private stamp = '';
  private error = false;
  private checkedAt = 0;
  constructor(home: string) { this.path = privateWordsPath(home); this.patternsPath = privatePatternsPath(home); this.read(); }
  private readPatterns() {
    try {
      const stat = statSync(this.patternsPath);
      if (stat.size > 262_144) throw Error('PRIVATE_PATTERNS_INVALID');
      const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
      if (stamp !== this.patternsStamp) { this.patterns = PrivatePatternsSchema.parse(JSON.parse(readFileSync(this.patternsPath, 'utf8'))).patterns; this.patternsStamp = stamp; }
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.patterns = []; this.patternsStamp = ''; return false; }
      return true; // Invalid: the last valid patterns stay.
    }
  }
  read(): { rules: PrivateWords; error: boolean; path: string } {
    this.checkedAt = Date.now();
    const patternsError = this.readPatterns();
    try {
      const stat = statSync(this.path);
      if (stat.size > 65_536) throw Error('PRIVATE_WORDS_INVALID');
      const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
      if (stamp !== this.stamp) {
        this.rules = PrivateWordsSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
        this.stamp = stamp;
      }
      this.error = false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { if (this.stamp) this.rules = emptyPrivateWords(); this.stamp = ''; this.error = false; }
      else this.error = true;
    }
    return { rules: this.view(), error: this.error || patternsError, path: this.path };
  }
  private cache: { rules: PrivateWords; patterns: string[]; view: PrivateWords } | null = null;
  /** The literal lists plus the patterns, one stable object until either changes. */
  private view(): PrivateWords {
    if (!this.cache || this.cache.rules !== this.rules || this.cache.patterns !== this.patterns) this.cache = { rules: this.rules, patterns: this.patterns, view: { ...this.rules, patterns: this.patterns } };
    return this.cache.view;
  }
  /** Bound filesystem work when a snapshot classifies thousands of strings. */
  current(): PrivateWords { if (Date.now() - this.checkedAt > 1_000) this.read(); return this.view(); }
  write(raw: unknown) {
    // Strict schema: a `patterns` key is refused. Patterns are never written here.
    const rules = PrivateWordsSchema.parse(raw);
    const content = `${JSON.stringify(rules, null, 2)}\n`;
    if (Buffer.byteLength(content) > 65_536) throw new z.ZodError([{ code: 'custom', path: [], message: 'PRIVATE_WORDS_TOO_LARGE' }]);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, content, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.path);
    return this.read();
  }
}
