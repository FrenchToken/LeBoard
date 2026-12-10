// One-off import of existing agent HTML pages into the Artifacts section, with each file's own date.
//   node --import tsx scripts/import-pages.ts SPEC.json
// SPEC: [{"file":"/abs/page.html","title":"…","project":"atlas","purpose":"status","origin":"work","topics":["agent-sandbox"],"sessionId":null,"summary":"…"}]
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { loadRuntime } from '../server/config';
import { openGuardedPages } from '../server/page-guard';

const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')) as { file: string; title: string; project: string; purpose: string; origin: string; topics?: string[]; sessionId?: string | null; summary?: string }[];
// #409: the store checks what each page teaches and keeps the regions programmes ref, as the Board's route does.
const { pages, close } = openGuardedPages(loadRuntime());
try {
for (const item of spec) {
  const path = realpathSync(item.file);
  const receipt = pages.publish({ title: item.title, html: readFileSync(path, 'utf8'), project: item.project as never, purpose: item.purpose as never, origin: item.origin as never, topics: item.topics, summary: item.summary },
    { provider: 'import', sessionId: item.sessionId ?? null, path }, statSync(path).mtime);
  console.log(JSON.stringify(receipt));
}
} finally { close(); }
