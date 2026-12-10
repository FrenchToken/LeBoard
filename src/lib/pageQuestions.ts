export { linkedPageIds, linkedDocumentIds, linkedStep, linkedReaders, readerStep, pageVersion, type ReaderReference } from '../../shared/page-questions';
import type { InputRequest } from '../../shared/attention';
import { linkedReaders, pageVersion, readerStep, type ReaderReference } from '../../shared/page-questions';

export function inboxReader(request: InputRequest, query: string, hash: string): ReaderReference | null {
  const ref = linkedReaders(request)[0];
  if (!ref) return null;
  const params = new URLSearchParams(query);
  const step = hash || readerStep(request, ref) || `q-${request.id}`;
  if (ref.store === 'page') return { ...ref, version: pageVersion(params.get('v')) ?? ref.version, step };
  const reading = new URLSearchParams(ref.query);
  for (const key of ['revision', 'question', 'view', 'at']) if (params.has(key)) reading.set(key, params.get(key)!);
  return { ...ref, query: reading.toString() ? `?${reading}` : '', step };
}

export function inboxListQuery(query: string): string {
  const params = new URLSearchParams(query);
  for (const key of ['v', 'revision', 'question', 'view', 'at']) params.delete(key);
  return params.size ? `?${params}` : '';
}
