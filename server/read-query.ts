/*
 * #398: `observer=1` marks a read-only observer on any URL (src/lib/uiTelemetry.ts; some routes read it to refuse a
 * write). A GET route that validates its whole query with a strict schema reads it through this function, so the
 * observer flag never fails validation (`Unrecognized key: "observer"`). Every other unknown key is still refused.
 */
export function readQuery(query: Record<string, string>): Record<string, string> {
  const { observer: _observer, ...rest } = query;
  return rest;
}
