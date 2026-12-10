// Reviewed tags for pages published before 29/10: project, purpose, origin, and optionally topics, ticket, creator.
// Metadata only: no new version, no read change. Each line is checked like a publish.
//   node --import tsx scripts/retag-pages.ts SPEC.json
// SPEC: [{"id":"sandbox-sizes","project":"atlas","purpose":"decide","origin":"work","creator":{"provider":"claude","sessionId":"…"}}]
import { readFileSync } from 'node:fs';
import { loadRuntime } from '../server/config';
import { PageRetagSchema, PageStore } from '../server/page-store';

const spec = PageRetagSchema.array().parse(JSON.parse(readFileSync(process.argv[2], 'utf8')));
const pages = new PageStore(loadRuntime().dataDir);
for (const item of spec) {
  const page = pages.retag(item);
  console.log(JSON.stringify({ id: page.id, project: page.project, purpose: page.purpose, origin: page.origin, creator: page.creator?.sessionId ?? null }));
}
