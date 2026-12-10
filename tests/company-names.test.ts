import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Store digests so the privacy guard does not contain the words it rejects.
const denied = [
  {
    "length": 9,
    "hash": "13c39698e109715492b9749bc961df688067f982fa0fde4825279551b606354a",
    "wholeWord": false
  },
  {
    "length": 10,
    "hash": "0a3b4fb19d2ba517cd0088f77f2ac6888aa82db8e1154c26436f8da25eec0641",
    "wholeWord": false
  },
  {
    "length": 7,
    "hash": "5d1c06bfdcfaf30717205d453d47c6c86533ca1260d5212086b26665e3c216b4",
    "wholeWord": false
  },
  {
    "length": 8,
    "hash": "224d36f179b08160d42940ccc38c26d4e4111f7d40fd5f9ec4c6edf1ed50b395",
    "wholeWord": false
  },
  {
    "length": 5,
    "hash": "ffcdbd62a6877e4adf0068bf28b5362e9a077a3a91adc24da792d0b5861b7de7",
    "wholeWord": false
  },
  {
    "length": 6,
    "hash": "d7d750eb5de47faa2d94fb810c6d19d494f13b93213f8ebdfd218a474c07a5ab",
    "wholeWord": false
  },
  {
    "length": 3,
    "hash": "85262adf74518bbb70c7cb94cd6159d91669e5a81edf1efebd543eadbda9fa2b",
    "wholeWord": true
  }
];
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function nameScanner(entries: typeof denied) {
  const whole = new Set(entries.filter(entry => entry.wholeWord).map(entry => entry.hash));
  const substrings = new Map<number, Set<string>>();
  for (const entry of entries.filter(entry => !entry.wholeWord)) {
    if (!substrings.has(entry.length)) substrings.set(entry.length, new Set());
    substrings.get(entry.length)!.add(entry.hash);
  }
  const cache = new Map<string, boolean>();
  return (text: string): boolean => {
    for (const token of text.toLowerCase().match(/[a-z0-9_-]+/g) ?? []) {
      if (cache.has(token)) { if (cache.get(token)) return true; continue; }
      let found = token.split('-').some(word => whole.has(hash(word)));
      for (const [length, hashes] of substrings) for (let start = 0; !found && start <= token.length - length; start++) {
        if (hashes.has(hash(token.slice(start, start + length)))) found = true;
      }
      cache.set(token, found);
      if (found) return true;
    }
    return false;
  };
}
const containsCompanyName = nameScanner(denied);

test('tracked paths and file contents contain no company names', () => {
  const root = resolve(import.meta.dirname, '..');
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(files.length > 0, 'scan the tracked tree, never an empty fixture');
  // A binary file (a NUL byte) is not text: a three-letter token in compressed image bytes is not a name. Its path is still scanned.
  const text = (file: string) => { const bytes = readFileSync(resolve(root, file)); return bytes.includes(0) ? '' : bytes.toString('utf8'); };
  const leaks = files.filter(file => containsCompanyName(file) || containsCompanyName(text(file)));
  assert.deepEqual(leaks, [], 'Remove company names from these tracked files.');
});

test('the guard accepts generic examples and ordinary words', () => {
  assert.equal(containsCompanyName('acme/atlas_app atlas-manager even event receiver'), false);
});

test('the guard detects mixed case, substrings and whole-word boundaries', () => {
  const scan = nameScanner([{ length: 5, hash: hash('atlas'), wholeWord: false }, { length: 3, hash: hash('sun'), wholeWord: true }]);
  for (const text of ['ATLAS', 'myatlas_app', 'mono-atlas', 'Sun', '/sun/', 'sun-manager']) assert.equal(scan(text), true, text);
  for (const text of ['sunny', 'sun_app', 'sundial', 'generic examples']) assert.equal(scan(text), false, text);
});
