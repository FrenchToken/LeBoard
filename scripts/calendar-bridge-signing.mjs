/**
 * #330: the first valid "Apple Development" identity in `security find-identity -v -p codesigning` output,
 * or "-" (ad hoc) when there is none. A stable identity keeps the macOS Calendar permission across rebuilds.
 */
export function signingIdentity(listing) {
  for (const line of String(listing).split('\n')) {
    const match = line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"Apple Development: [^"]+"\s*$/);
    if (match) return match[1];
  }
  return '-';
}
