import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NewsStore } from '../server/news-store';
import { WorkBriefStore } from '../server/work-brief-store';
import { RoutineStageSettings } from '../server/routine-stage-settings';
import { loadSkillStage, skillPromptValues, SKILL_NOT_LOADED } from '../server/skill-stage';
import { admitScheduledInput, MAX_SKILL_CHARS, PREPARED_SUMMARY_LIMIT } from '../server/scheduled-reader-policy';
import { nativeNewsCall } from '../server/news-native';
import { prepareNewsEdition } from '../server/news-pipeline';
import { CardSchema, ExplainSchema } from '../server/news-cards';
import { EditorialSchema, publicSources } from '../server/news-validation';
import type { RawNewsItem, SourceCollection } from '../server/news-collect';
import { workModel } from '../server/work-brief-native';
import { prepareWorkBrief } from '../server/work-brief-pipeline';
import type { WorkPacket } from '../server/work-brief-source';
import { compactCourses, consolidationPrompt, materialBudget, planConsolidation } from '../server/course-consolidation-input';
import type { Runtime } from '../server/config';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function bundledReceipt(skill: string) {
  const path = join(import.meta.dirname, '..', 'skills', skill, 'SKILL.md');
  return {skill, path, sha256: sha(readFileSync(path, 'utf8')), loaded: true, status: 'loaded'};
}

function writeSkill(dir: string, name: string, content: string): { path: string; sha256: string } {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'SKILL.md');
  writeFileSync(file, content, 'utf8');
  return { path: file, sha256: sha(content) };
}

const proseGuidance = 'Use short, plain sentences in prose fields.';
const chatRules = '\n## Answer first\nOpen the chat reply with a verdict.\n';

test('skill size uses the scheduled character limit and refuses an oversized preferred file', async t => {
  const home = mkdtempSync(join(tmpdir(), 'mb-skill-size-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const skills = join(home, 'Regie', 'skills');
  const atLimit = '界'.repeat(MAX_SKILL_CHARS);
  writeSkill(join(skills, 'skills'), 'voix', atLimit);
  const runtime = { home };
  assert.equal((await loadSkillStage(runtime, 'voix')).text, atLimit);
  writeSkill(join(skills, 'skills'), 'voix', atLimit + '!');
  writeSkill(join(skills, 'board'), 'voix', 'Fallback.');
  for (const options of [{}, { format: 'json' as const }]) {
    const rejected = await loadSkillStage(runtime, 'voix', options);
    assert.equal(rejected.loaded, false);
    assert.equal(rejected.chars, 0);
    assert.equal(rejected.receipt.status, 'skill-too-long');
    assert.equal(rejected.receipt.sha256, null);
    assert.match(rejected.receipt.path ?? '', /skills\/voix\/SKILL\.md$/);
    assert.deepEqual(skillPromptValues(rejected), { skillSha: 'not-loaded', skill: SKILL_NOT_LOADED });
  }
});

test('JSON stages use prose-only voix guidance and retain the source hash', async t => {
  const home = mkdtempSync(join(tmpdir(), 'mb-skill-json-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const skills = join(home, 'Regie', 'skills', 'skills');
  writeSkill(skills, 'voix', chatRules);
  writeSkill(skills, 'cours', 'Course-specific rules.');
  const runtime = { home };
  const regular = await loadSkillStage(runtime, 'voix');
  const json = await loadSkillStage(runtime, 'voix', { format: 'json' });
  assert.equal(regular.text, chatRules);
  assert.equal(json.loaded, true);
  assert.deepEqual(json.receipt, regular.receipt);
  assert.equal(json.sha256, sha(chatRules));
  assert.ok(json.text.includes(proseGuidance));
  assert.ok(!json.text.includes('Open the chat reply'));
  assert.equal(json.chars, json.text.length);
  assert.equal((await loadSkillStage(runtime, 'cours', { format: 'json' })).text, 'Course-specific rules.');
  assert.equal((await loadSkillStage(runtime, 'missing-skill', { format: 'json' })).receipt.status, SKILL_NOT_LOADED);
});

test('loadSkillStage resolves from skillsHome, ~/.claude/skills symlinks, Board skills, and reports skill not loaded when absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-skill-stage-'));
  try {
    const emptyHome = join(root, 'empty-home');
    mkdirSync(emptyHome, { recursive: true });
    const missing = await loadSkillStage({ home: emptyHome, config: { sessionRoots: [] } }, 'not-installed-example');
    assert.equal(missing.loaded, false);
    assert.equal(missing.sha256, null);
    assert.equal(missing.path, null);
    assert.equal(missing.chars, 0);
    assert.deepEqual(missing.receipt, { skill: 'not-installed-example', loaded: false, status: SKILL_NOT_LOADED, sha256: null, path: null });

    // 1. Skills home (a configured skills directory with <name>/SKILL.md)
    const home1 = join(root, 'home1');
    const voixText = '# voix\nWrite short plain sentences. Define each technical term at first use.\n';
    const created = writeSkill(join(home1, 'Regie', 'skills', 'skills'), 'voix', voixText);
    const loaded1 = await loadSkillStage({ home: home1, config: { sessionRoots: [] } }, 'voix');
    assert.equal(loaded1.loaded, true);
    assert.equal(loaded1.text, voixText);
    assert.equal(loaded1.sha256, created.sha256);
    assert.equal(loaded1.chars, voixText.length);
    assert.equal(loaded1.receipt.status, 'loaded');
    assert.equal(loaded1.receipt.sha256, created.sha256);
    assert.ok(loaded1.receipt.path?.endsWith('/voix/SKILL.md'));

    // 2. a provider skills directory containing <name> symlink when skillsHome does not exist
    const home2 = join(root, 'home2'), targetDir = join(root, 'external-skills');
    const coursText = '# cours\nOne programme per subject; steps in order.\n';
    const ext = writeSkill(targetDir, 'cours', coursText);
    mkdirSync(join(home2, '.claude', 'skills'), { recursive: true });
    symlinkSync(join(targetDir, 'cours'), join(home2, '.claude', 'skills', 'cours'));
    const loaded2 = await loadSkillStage({ home: home2, config: { sessionRoots: [] } }, 'cours');
    assert.equal(loaded2.loaded, true);
    assert.equal(loaded2.sha256, ext.sha256);
    assert.ok(loaded2.receipt.path?.endsWith('/external-skills/cours/SKILL.md'));

    // 3. Bundled Board skill
    const boardSkill = await loadSkillStage({ home: emptyHome, config: { sessionRoots: [] } }, 'board-question');
    assert.equal(boardSkill.loaded, true);
    assert.ok(boardSkill.sha256 && boardSkill.sha256.length === 64);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('admitScheduledInput bounds the injected skill allowance to MAX_SKILL_CHARS', () => {
  const strong = { provider: 'claude' as const, model: 'claude-opus-5-5' as const, effort: 'high' as const };
  admitScheduledInput(strong, 'prepared-summary', 'x'.repeat(PREPARED_SUMMARY_LIMIT + 5_000 - 1), 5_000);
  assert.throws(() => admitScheduledInput(strong, 'prepared-summary', 'x'.repeat(PREPARED_SUMMARY_LIMIT + 5_000), 5_000), /ROUTINE_PREPARED_SUMMARY_TOO_LARGE/);
  assert.throws(() => admitScheduledInput(strong, 'prepared-summary', 'x'.repeat(PREPARED_SUMMARY_LIMIT + MAX_SKILL_CHARS), MAX_SKILL_CHARS + 10_000), /ROUTINE_PREPARED_SUMMARY_TOO_LARGE/);
});

test('news synthesis injects voix skill into the prompt, logs sha256 in run & receipt.json (Claude and Codex), and falls back to the bundled skill on a clean installation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-news-skill-'));
  const bin = join(root, 'bin'), oldPath = process.env.PATH;
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), `#!${process.execPath}
let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{
  const fs=require('node:fs');
  fs.writeFileSync(process.cwd()+'/seen-prompt.txt',input);
  console.log(JSON.stringify({is_error:false,session_id:'11111111-1111-4111-8111-111111111111',modelUsage:{'claude-opus-5-5':{outputTokens:40}},structured_output:{ready:true}}));
});
`, { mode: 0o700 });
    writeFileSync(join(bin, 'codex'), `#!${process.execPath}
let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{
  const fs=require('node:fs'),args=process.argv.slice(2);
  fs.writeFileSync(process.cwd()+'/seen-prompt.txt',input);
  fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({ready:true}));
  console.log(JSON.stringify({type:'thread.started',thread_id:'22222222-2222-4222-8222-222222222222'}));
  console.log(JSON.stringify({type:'turn.completed'}));
});
`, { mode: 0o700 });

    const homeWithSkill = join(root, 'home-with-skill');
    const voixBody = '# voix\nShort plain sentences. Define each technical term at first use.\n' + 'Rule detail. '.repeat(450) + chatRules;
    const created = writeSkill(join(homeWithSkill, 'Regie', 'skills', 'skills'), 'voix', voixBody);

    const dataDir = join(root, 'data-loaded');
    mkdirSync(dataDir, { recursive: true });
    const board = new BoardStore(join(dataDir, 'board.sqlite'));
    const store = new NewsStore(board.db, true, dataDir);
    const runtime: Runtime = { home: homeWithSkill, dataDir, config: { sessionRoots: [] }, demo: true, port: 47831 };
    const raw: RawNewsItem = { id: 'r1', sourceId: 'openai-news', url: 'https://openai.com/index/synthetic-skill', title: 'Synthetic release', publishedAt: '2026-11-26T08:00:00Z', text: 'A synthetic release with concrete numbers.', signal: null, scope: 'full' };
    const collect = async (sources: ReturnType<typeof publicSources>): Promise<SourceCollection[]> => sources.map(s =>
      s.id === 'openai-news' ? { sourceId: s.id, state: 'read', items: [raw], inWindow: 1, requests: 1, ms: 1, httpStatus: 200, error: null } : { sourceId: s.id, state: 'empty', items: [], inWindow: 0, requests: 1, ms: 1, httpStatus: 200, error: null });
    let capturedPrompt = '';
    let capturedSkill: unknown = null;
    const call: typeof nativeNewsCall = async (options) => {
      if (options.schema === CardSchema) return { value: { cards: [{ id: 'r1', what: 'Synthetic launch', summary: 'Concrete numbers announced.', section: 'models', importance: 4, topics: ['models'] }] }, nativeSessionId: randomUUID(), receipts: new Set(), inputTokens: 10, outputTokens: 10, observedAt: '2026-11-26T08:01:00Z', reused: false };
      if (options.schema === EditorialSchema) {
        capturedPrompt = options.prompt;
        capturedSkill = options.skill;
        return { value: { lede: { en: 'A release shipped.', fr: 'Une sortie est arrivée.' }, coverageNote: { en: 'All read.', fr: 'Tout lu.' }, stories: [{ section: 'models', rank: 1, itemIds: ['r1'], headline: { en: 'Synthetic model', fr: 'Modèle synthétique' }, whatChanged: { en: 'Doubled speed.', fr: 'Vitesse doublée.' }, whyItMatters: { en: 'Cuts run cost.', fr: 'Réduit le coût.' }, priority: 'know' }], alsoNoted: [] }, nativeSessionId: randomUUID(), receipts: new Set(), inputTokens: 50, outputTokens: 50, observedAt: '2026-11-26T08:02:00Z', reused: false };
      }
      if (options.schema === ExplainSchema) return { value: { explanation: { en: 'Plain explanation.', fr: 'Explication simple.' } }, nativeSessionId: randomUUID(), receipts: new Set(), inputTokens: 20, outputTokens: 20, observedAt: '2026-11-26T08:03:00Z', reused: false };
      throw new Error('unexpected schema');
    };
    const edition = await prepareNewsEdition(runtime, store, '2026-11-26', 'manual', call, () => Date.parse('2026-11-26T08:05:00Z'), collect);
    board.close();
    assert.ok(edition && ['complete', 'partial'].includes(edition.status), edition?.error ?? 'no edition');
    assert.ok(capturedPrompt.includes(proseGuidance));
    assert.ok(!capturedPrompt.includes('Open the chat reply'));
    assert.ok(capturedPrompt.includes(`<skill name="voix" sha256="${created.sha256}">`), 'prompt tags voix with exact sha256');
    const coordRun = edition!.runs.find(r => r.role === 'coordinator' && r.batch === 'edition');
    assert.equal(coordRun?.skill?.skill, 'voix');
    assert.equal(coordRun?.skill?.loaded, true);
    assert.equal(coordRun?.skill?.status, 'loaded');
    assert.equal(coordRun?.skill?.sha256, created.sha256);
    assert.deepEqual(capturedSkill, coordRun?.skill);

    // Direct nativeNewsCall writes skill into receipt.json on both Claude and Codex paths
    process.env.PATH = bin;
    const skillObj = await loadSkillStage(runtime, 'voix', { format: 'json' });
    const schema = z.object({ ready: z.boolean() }).strict();
    const claudeDir = join(root, 'native-news-claude');
    await nativeNewsCall({ provider: 'claude', selection: { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }, directory: claudeDir, input: 'prepared-summary', prompt: capturedPrompt, schema, onSession: () => {}, skill: skillObj.receipt, skillChars: skillObj.chars });
    const claudeReceipt = JSON.parse(readFileSync(join(claudeDir, 'receipt.json'), 'utf8'));
    assert.equal(claudeReceipt.skill.sha256, created.sha256);
    assert.equal(claudeReceipt.skill.skill, 'voix');
    assert.ok(readFileSync(join(claudeDir, 'seen-prompt.txt'), 'utf8').includes(proseGuidance));

    const codexDir = join(root, 'native-news-codex');
    await nativeNewsCall({ provider: 'codex', selection: { provider: 'codex', model: 'gpt-6-astra', effort: 'medium' }, directory: codexDir, input: 'prepared-summary', prompt: capturedPrompt, schema, onSession: () => {}, skill: skillObj.receipt, skillChars: skillObj.chars });
    const codexReceipt = JSON.parse(readFileSync(join(codexDir, 'receipt.json'), 'utf8'));
    assert.equal(codexReceipt.skill.sha256, created.sha256);
    assert.ok(readFileSync(join(codexDir, 'seen-prompt.txt'), 'utf8').includes(proseGuidance));
    process.env.PATH = oldPath;

    // A clean installation loads the bundled skill.
    const emptyHome = join(root, 'home-missing'), dataMissing = join(root, 'data-missing');
    mkdirSync(emptyHome, { recursive: true }); mkdirSync(dataMissing, { recursive: true });
    const board2 = new BoardStore(join(dataMissing, 'board.sqlite'));
    const store2 = new NewsStore(board2.db, true, dataMissing);
    let missingPrompt = '';
    const editionMissing = await prepareNewsEdition({ home: emptyHome, dataDir: dataMissing, config: { sessionRoots: [] }, demo: true, port: 47831 }, store2, '2026-11-26', 'manual', async (options) => {
      if (options.schema === EditorialSchema) missingPrompt = options.prompt;
      return call(options);
    }, () => Date.parse('2026-11-26T08:05:00Z'), collect);
    board2.close();
    assert.ok(editionMissing && ['complete', 'partial'].includes(editionMissing.status));
    assert.ok(missingPrompt.includes(`<skill name="voix" sha256="${bundledReceipt('voix').sha256}">`));
    const missingRun = editionMissing!.runs.find(r => r.role === 'coordinator' && r.batch === 'edition');
    assert.deepEqual(missingRun?.skill, bundledReceipt('voix'));
  } finally {
    process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test('work brief injects voix skill into synthesis prompt, logs sha256 in edition & completed.json (Claude and Codex), and falls back to the bundled skill on a clean installation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-skill-'));
  const bin = join(root, 'bin'), oldPath = process.env.PATH;
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), `#!${process.execPath}
let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{
  const fs=require('node:fs');
  fs.writeFileSync(process.cwd()+'/seen-prompt.txt',input);
  console.log(JSON.stringify({is_error:false,session_id:'33333333-3333-4333-8333-333333333333',modelUsage:{'claude-opus-5-5':{outputTokens:20}},structured_output:{ready:true}}));
});
`, { mode: 0o700 });
    writeFileSync(join(bin, 'codex'), `#!${process.execPath}
let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{
  const fs=require('node:fs'),args=process.argv.slice(2);
  fs.writeFileSync(process.cwd()+'/seen-prompt.txt',input);
  fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({ready:true}));
  console.log(JSON.stringify({type:'thread.started',thread_id:'44444444-4444-4444-8444-444444444444'}));
});
`, { mode: 0o700 });

    const homeWithSkill = join(root, 'home-with-skill');
    const voixBody = '# voix\nShort sentences. Plain words. Answer first.\n' + 'Concrete rule. '.repeat(400) + chatRules;
    const created = writeSkill(join(homeWithSkill, 'Regie', 'skills', 'skills'), 'voix', voixBody);

    const sessionId = 'claude:' + randomUUID();
    const makePacket = (): WorkPacket => ({
      sources: [{ session: { id: sessionId, nativeId: sessionId.slice(7), provider: 'claude', title: 'Skill injection', cwd: null, parentId: null, lastInteractionAt: '2026-11-25T10:00:00Z', messages: 1, readState: 'read', summary: null }, messages: [{ id: 'm1', at: '2026-11-25T10:00:00Z', role: 'user', text: 'Ship skill loading.' }], githubIds: [] }],
      github: [],
      coverage: { filesScanned: 1, messages: 1, skippedRecords: 0, excludedInternal: 0, warnings: [] },
    });
    const txt = (en: string, fr: string) => ({ en, fr });
    const captured: { kind: string; prompt: string; skill: unknown }[] = [];
    const stubModel = async (_dir: string, prompt: string, _schema: unknown, _onSession: unknown, validate?: (v: any) => void, _selected?: unknown, kind = 'bulk-reader', _timeout?: number, skill?: unknown) => {
      captured.push({ kind, prompt, skill });
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf('DATA:\n') + 6));
      const value = Array.isArray(data)
        ? { sessions: data.map((s: any) => ({ sessionId: s.session.id, summary: txt('Read work.', 'Travail lu.'), outcomes: [txt('Done.', 'Fait.')], decisions: [], nextStep: txt('Continue.', 'Continuer.'), recall: [], githubIds: [] })) }
        : { summary: txt('Summary.', 'Résumé.'), topics: [{ id: 't1', title: txt('Skills', 'Compétences'), summary: txt('Added skill loading.', 'Chargement ajouté.'), outcomes: [], decisions: [], nextStep: txt('Resume S1.', 'Reprendre S1.'), sessionIds: [data.notes[0].sessionId], githubIds: [], resumeSessionId: data.notes[0].sessionId }], recall: [], priorityTopicIds: ['t1'] };
      validate?.(value);
      return value;
    };

    const board = new BoardStore(':memory:'), store = new WorkBriefStore(board.db);
    const runtime: Runtime = { home: homeWithSkill, dataDir: join(root, 'data'), config: { sessionRoots: [] }, demo: true, port: 47831 };
    const edition = await prepareWorkBrief(runtime, store, '2026-11-26', { collect: async () => makePacket(), github: async r => r, model: stubModel as any });
    board.close();
    assert.equal(edition.status, 'complete');
    const readerCall = captured.find(c => c.kind === 'bulk-reader'), synthCall = captured.find(c => c.kind === 'prepared-summary');
    assert.ok(readerCall && !readerCall.prompt.includes('<skill name="voix"'), 'work readers do not inject voix');
    assert.ok(synthCall && synthCall.prompt.includes(proseGuidance));
    assert.ok(!synthCall.prompt.includes('Open the chat reply'));
    assert.ok(synthCall.prompt.includes(`<skill name="voix" sha256="${created.sha256}">`));
    assert.equal(edition.skill?.skill, 'voix');
    assert.equal(edition.skill?.loaded, true);
    assert.equal(edition.skill?.status, 'loaded');
    assert.equal(edition.skill?.sha256, created.sha256);

    // Direct workModel writes skill into completed.json on Claude and Codex
    process.env.PATH = bin;
    const loaded = await loadSkillStage(runtime, 'voix', { format: 'json' });
    const schema = z.object({ ready: z.boolean() }).strict();
    const claudeDir = join(root, 'work-claude');
    await workModel(claudeDir, synthCall.prompt, schema, () => {}, undefined, { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }, 'prepared-summary', 30_000, { receipt: loaded.receipt, chars: loaded.chars });
    const claudeCompleted = JSON.parse(readFileSync(join(claudeDir, 'completed.json'), 'utf8'));
    assert.equal(claudeCompleted.skill.sha256, created.sha256);
    assert.ok(readFileSync(join(claudeDir, 'seen-prompt.txt'), 'utf8').includes(proseGuidance));

    const codexDir = join(root, 'work-codex');
    await workModel(codexDir, synthCall.prompt, schema, () => {}, undefined, { provider: 'codex', model: 'gpt-6-astra', effort: 'medium' }, 'prepared-summary', 30_000, { receipt: loaded.receipt, chars: loaded.chars });
    const codexCompleted = JSON.parse(readFileSync(join(codexDir, 'completed.json'), 'utf8'));
    assert.equal(codexCompleted.skill.sha256, created.sha256);
    assert.ok(readFileSync(join(codexDir, 'seen-prompt.txt'), 'utf8').includes(proseGuidance));
    process.env.PATH = oldPath;

    // Missing-skill case
    const emptyHome = join(root, 'home-missing');
    mkdirSync(emptyHome, { recursive: true });
    captured.length = 0;
    const board2 = new BoardStore(':memory:'), store2 = new WorkBriefStore(board2.db);
    const editionMissing = await prepareWorkBrief({ home: emptyHome, dataDir: join(root, 'data2'), config: { sessionRoots: [] }, demo: true, port: 47831 }, store2, '2026-11-26', { collect: async () => makePacket(), github: async r => r, model: stubModel as any });
    board2.close();
    assert.equal(editionMissing.status, 'complete');
    assert.deepEqual(editionMissing.skill, bundledReceipt('voix'));
    assert.ok(captured.find(c => c.kind === 'prepared-summary')!.prompt.includes(`<skill name="voix" sha256="${bundledReceipt('voix').sha256}">`));
  } finally {
    process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test('evening course injects cours skill on Claude and Codex paths, logs sha256 in receipt, and falls back to the bundled skill on a clean installation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-course-skill-'));
  const bin = join(root, 'bin'), learning = join(root, 'learning');
  try {
    mkdirSync(bin); mkdirSync(join(learning, 'courses'), { recursive: true });
    writeFileSync(join(learning, 'courses', 'synthetic.json'), JSON.stringify({
      schema: 'master-board.course/1', id: 'synthetic', title: 'Synthetic course', goal: 'Understand bounded course runs.', summary: 'Synthetic data only.',
      concepts: [{ id: 'storage', title: 'Storage', summary: 'Stored files.', parentId: null, relatedIds: [], prerequisiteIds: [], artifactIds: [] }],
      sections: [{ id: 's1', title: 'Basics', summary: 'Intro summary.', conceptIds: ['storage'], artifactIds: [] }],
      artifactIds: [], consolidation: null,
    }));
    writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs=require('node:fs'),id=process.argv[process.argv.indexOf('--session-id')+1],model=process.argv[process.argv.indexOf('--model')+1];
let prompt='';process.stdin.on('data',b=>prompt+=b);process.stdin.on('end',()=>{
  fs.writeFileSync(process.env.MASTER_BOARD_DATA_DIR+'/seen-claude-prompt.txt',prompt);
  console.log(JSON.stringify({is_error:false,session_id:id,modelUsage:{[model]:{outputTokens:20}},result:JSON.stringify({updates:[],reminder:{courseId:'synthetic',artifactId:null,questionId:null,text:'Reprends le cours synthétique.'},notes:['Checked.']})}));
});
`, { mode: 0o700 });
    writeFileSync(join(bin, 'codex'), `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
let prompt='';process.stdin.on('data',b=>prompt+=b);process.stdin.on('end',()=>{
  fs.writeFileSync(process.env.MASTER_BOARD_DATA_DIR+'/seen-codex-prompt.txt',prompt);
  fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({updates:[],reminder:{courseId:'synthetic',artifactId:null,questionId:null,text:'Reprends le cours synthétique.'},notes:['Checked on Codex.']}));
  console.log(JSON.stringify({type:'thread.started',thread_id:'55555555-5555-4555-8555-555555555555'}));
  console.log(JSON.stringify({type:'turn.completed'}));
});
`, { mode: 0o700 });

    // Realistic ~8,100-char cours skill to verify budget math under PREPARED_SUMMARY_LIMIT
    const homeWithSkill = join(root, 'home-with-cours');
    const coursBody = '# cours: programmes, steps and practice\nOne programme per subject. No question arrives cold.\n' + 'Course guidance line. '.repeat(365);
    const created = writeSkill(join(homeWithSkill, 'Regie', 'skills', 'skills'), 'cours', coursBody);

    const runCase = (name: string, home: string, provider: 'claude' | 'codex') => {
      const dataDir = join(root, name);
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ sessionRoots: [], personal: { learningRoot: learning, memoryRoot: join(root, 'memory') } }));
      const board = new BoardStore(join(dataDir, 'board.sqlite'));
      const artifacts = new ArtifactStore(board.db, { home, dataDir, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: learning } } });
      artifacts.register({ schema: 'master-board.artifact/1', id: 'work-source', title: 'Work material', kind: 'explanation', context: 'study', origin: { kind: 'work' }, externalUrl: 'https://example.org/work', summary: 'Synthetic consolidation candidate.', creator: null, links: [], conceptIds: ['storage'], questions: [] });
      if (provider === 'codex') {
        const settings = new RoutineStageSettings(board.db), entry = settings.get('evening-course');
        settings.mutate('evening-course', { requestId: randomUUID(), expectedVersion: entry.version, stages: { ...entry.stages, consolidation: { provider: 'codex', model: 'gpt-6-astra', effort: 'medium' } }, reason: 'Synthetic Codex consolidation test' });
      }
      board.close();
      const res = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/course-evening.ts'], { env: { ...process.env, HOME: home, PATH: bin, MASTER_BOARD_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 15_000 });
      assert.equal(res.status, 0, `${name} failed: ${res.stderr}\n${res.stdout}`);
      const dir = join(dataDir, 'artifacts', 'evening'), file = readdirSync(dir).find(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))!;
      const receipt = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      return { dataDir, dir, file, receipt };
    };

    // 1. Claude path with cours loaded
    const claudeCase = runCase('course-claude', homeWithSkill, 'claude');
    const claudePrompt = readFileSync(join(claudeCase.dataDir, 'seen-claude-prompt.txt'), 'utf8');
    assert.equal(claudeCase.receipt.status, 'complete');
    assert.ok(claudePrompt.includes(coursBody), 'Claude course prompt contains full cours SKILL.md');
    assert.ok(claudePrompt.includes(`<skill name="cours" sha256="${created.sha256}">`));
    assert.equal(claudeCase.receipt.skill.skill, 'cours');
    assert.equal(claudeCase.receipt.skill.loaded, true);
    assert.equal(claudeCase.receipt.skill.status, 'loaded');
    assert.equal(claudeCase.receipt.skill.sha256, created.sha256);
    assert.deepEqual(claudeCase.receipt.stages.consolidation.skill, claudeCase.receipt.skill);

    // 2. Codex path with cours loaded
    const codexCase = runCase('course-codex', homeWithSkill, 'codex');
    const codexPrompt = readFileSync(join(codexCase.dataDir, 'seen-codex-prompt.txt'), 'utf8');
    assert.equal(codexCase.receipt.status, 'complete');
    assert.equal(codexCase.receipt.provider, 'codex');
    assert.ok(codexPrompt.includes(coursBody), 'Codex course prompt contains full cours SKILL.md');
    assert.ok(codexPrompt.includes(`<skill name="cours" sha256="${created.sha256}">`));
    assert.equal(codexCase.receipt.skill.sha256, created.sha256);
    const day = codexCase.file.slice(0, 10);
    const codexCompletedPath = join(codexCase.dir, 'runs', day, 'codex', 'completed.json');
    assert.ok(existsSync(codexCompletedPath), 'Codex completed.json receipt written');
    assert.equal(JSON.parse(readFileSync(codexCompletedPath, 'utf8')).skill.sha256, created.sha256);

    // 3. A clean installation records the bundled skill.
    const emptyHome = join(root, 'home-missing-cours');
    mkdirSync(emptyHome, { recursive: true });
    const missingCase = runCase('course-missing', emptyHome, 'claude');
    const missingPrompt = readFileSync(join(missingCase.dataDir, 'seen-claude-prompt.txt'), 'utf8');
    assert.equal(missingCase.receipt.status, 'complete');
    assert.ok(missingPrompt.includes(`<skill name="cours" sha256="${bundledReceipt('cours').sha256}">`));
    assert.deepEqual(missingCase.receipt.skill, bundledReceipt('cours'));

    // Direct unit check on course-consolidation-input helpers with loaded cours skill
    const loadedCours = await loadSkillStage({ home: homeWithSkill, config: { sessionRoots: [] } }, 'cours');
    const courses = compactCourses([{ id: 'c1', title: 'C1', goal: 'G', summary: 'S', concepts: [], sections: [], artifactIds: [], consolidation: null, revision: 'r1', source: '/x', warnings: [], artifacts: [], attempts: [], next: [] } as any]);
    const budget = materialBudget(courses, [], loadedCours);
    assert.ok(budget > 5_000, `materialBudget with real-size cours skill stays positive: ${budget}`);
    const plan = planConsolidation(courses, [], [], [], loadedCours);
    assert.equal(plan.mode, 'direct');
    if (plan.mode === 'direct') assert.ok(plan.prompt.includes(coursBody));
    const built = consolidationPrompt(courses, { mode: 'reader', courses: [] }, [], loadedCours);
    assert.ok(built.includes(`<skill name="cours" sha256="${created.sha256}">`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
