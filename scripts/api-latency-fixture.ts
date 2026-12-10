import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Bench } from './chat-bench/server';
import { demoSnapshot } from '../server/demo';
import { seedDemoWorkBrief } from '../server/work-brief-demo';
import { workDate } from '../server/work-brief-source';

/** All files and identities are synthetic. No schedules, drivers, credentials or real homes are used. */
export async function latencyFixture(http = false) {
  const home = mkdtempSync(join(tmpdir(), 'mb-api-latency-'));
  const bench = new Bench(home);
  try {
    await bench.start(process.env.CHAT_BENCH_DIST ?? 'dist');
    // Use valid Desktop mappings. The shared chat bench intentionally uses unmatched synthetic filenames.
    const desktopRoot=join(home,'Library/Application Support/Claude/claude-code-sessions');
    for(const account of readdirSync(desktopRoot))for(const org of readdirSync(join(desktopRoot,account))){
      const folder=join(desktopRoot,account,org);
      for(const file of readdirSync(folder)){
        const path=join(folder,file),row=JSON.parse(readFileSync(path,'utf8'));
        writeFileSync(path,JSON.stringify({...row,sessionId:file.slice(0,-5),cwd:'/synthetic-fixture-outside-root'}));
      }
    }
    for (let i = 0; i < 450; i++) bench.chat(String(i), `Synthetic conversation ${i}`, i === 0 ? 400 : 4);
    await bench.listen(process.env.CHAT_BENCH_DIST ?? 'dist', !http);
    const { service, store } = bench;
    const demo = demoSnapshot();
    const tickets = Array.from({ length: 300 }, (_, i) => ({ ...demo.tickets[i % demo.tickets.length],
      id: `fixture:${i}`, number: i + 1, title: `Synthetic task ${i}`, body: `Synthetic task ${i}. ` + 'A saved row can be read after a restart. '.repeat(190),
      repository: 'fixture/project', url: `https://github.com/fixture/project/issues/${i + 1}`, threadIds: [] }));
    service.github.forView = async () => ({ project: demo.project, tickets, statuses: demo.statuses, projects: demo.projects,
      fetchedAt: '2026-11-03T08:00:00Z', stale: false });
    service.github.get = service.github.forView;
    for(let i=0;i<350;i++){
      const ticket=tickets[i%tickets.length],session=bench.chats.get(String(i))!;
      service.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,sessionId:session.id,ticket:ticket.id,role:'implementer'},
        {kind:'human',sessionId:null,ref:'Synthetic benchmark assignment'},ticket);
    }
    // No CLI inventory, Keychain, model or real process is consulted.
    service.nativeActions.decorate = async sessions => sessions;
    service.codexActivity.forView = () => ({ observations: [], pending: false });
    const roles = service.personalAgents.all();
    for (const role of roles) {
      const chat = bench.chats.get(role.role === 'coach' ? '1' : '0')!;
      const row = store.db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(role.role) as { payload: string };
      store.db.prepare('UPDATE personal_agents SET native_id=?,payload=? WHERE role=?').run(chat.nativeId, JSON.stringify({ ...JSON.parse(row.payload), nativeId: chat.nativeId }), role.role);
      for (let i = 0; i < 30; i++) {
        const run = { id: randomUUID(), role: role.role, nativeId: chat.nativeId, status: 'completed', startedAt: '2026-11-03T08:00:00Z',
          finishedAt: '2026-11-03T08:01:00Z', reply: 'Synthetic completed reply. '.repeat(480), events: [], error: null };
        store.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(run.id, role.role, run.status, JSON.stringify(run));
      }
    }
    seedDemoWorkBrief(service.workBrief);
    const edition = service.workBrief.get(workDate(new Date()))!;
    for (let i = 0; i < 30; i++) {
      // Anchor on the Paris edition day, including the hour after midnight when UTC still names yesterday.
      const date = new Date(Date.parse(edition.date+'T12:00:00Z') - i * 86400_000).toISOString().slice(0, 10);
      service.workBrief.save({ ...edition, id: `work:${date}`, date,
        summary: { en: 'Synthetic daily summary. '.repeat(11000), fr: 'Synthetic daily summary. '.repeat(11000) } });
    }
    const bundle = join(home, 'bundle'), courses = join(service.artifacts.learningRoot, 'courses');
    mkdirSync(bundle); mkdirSync(courses, { recursive: true });
    const coach=join(service.artifacts.learningRoot,'coach');mkdirSync(coach,{recursive:true});
    writeFileSync(join(coach,'today.json'),JSON.stringify({v:1,updatedAt:new Date().toISOString(),items:[{
      id:'synthetic-next',title:'Read the synthetic saved row',detail:'Synthetic action for the page timing check.',date:workDate(),due:null,state:'open',link:null,source:'Synthetic fixture',start:null,end:null,
    }]}));
    writeFileSync(join(bundle, 'index.html'), '<p>Synthetic course</p>');
    for (let i = 0; i < 40; i++) service.artifacts.register({ schema: 'master-board.artifact/1', id: `fixture-${i}`, title: `Synthetic document ${i}`,
      kind: 'explanation', summary: 'A synthetic source.', entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [] }, bundle);
    for (let i = 0; i < 12; i++) writeFileSync(join(courses, `fixture-${i}.json`), JSON.stringify({ schema: 'master-board.course/1', id: `fixture-${i}`,
      title: `Synthetic course ${i}`, goal: 'Read a source.', summary: 'Synthetic course.', concepts: [], sections: [], artifactIds: [`fixture-${i}`], consolidation: null }));
    // Activity collection is a separate 90-second source. The benchmark supplies its completed synthetic result.
    service.workBriefActivity.snapshot = () => ({ activityToday: null, activityLoading: false });
    // Cold page means cold response caches over completed source discovery, as on a running Board.
    await service.native.list();
    await service.snapshot(false,true);
    await service.native.list();
    return { bench, service, store, home, nativeId: bench.chats.get('0')!.id,
      async close() { await bench.stop(); rmSync(home, { recursive: true, force: true }); } };
  } catch (error) { await bench.stop(); rmSync(home, { recursive: true, force: true }); throw error; }
}
