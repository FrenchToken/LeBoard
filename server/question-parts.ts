import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { REF_KINDS, refTarget } from '../shared/card-ref';
import type { InputRequest, PartAnswer, PartInput, PartsDraft, QuestionPart } from '../shared/attention';
import { ANSWER_LIMITS, renderPartAnswers } from '../shared/answer-limits';

const short = (max: number) => z.string().trim().min(1).max(max);
export const OptionMetricSchema = z.object({
  label: short(60),
  value: short(100),
  delta: short(60).optional(),
  tone: z.enum(['good', 'warn', 'bad', 'neutral']).optional(),
}).strict();
const optionExtras = {
  previewHtml: z.string().trim().min(1).max(32_768).optional(),
  metrics: z.array(OptionMetricSchema).min(1).max(6).optional(),
  pros: z.array(short(200)).min(1).max(5).optional(),
  cons: z.array(short(200)).min(1).max(5).optional(),
};
const drawStatus = z.enum(['ok', 'blocked', 'off']);
const draw = z.object({
  nodes: z.array(z.object({ id: short(40), kind: z.enum(['server', 'database', 'cloud', 'screen', 'file', 'job', 'queue', 'person', 'agent', 'code']), label: short(40), value: short(70).optional(), status: drawStatus.optional() }).strict()).min(1).max(12),
  edges: z.array(z.object({ from: short(40), to: short(40), label: short(40).optional(), status: drawStatus.optional() }).strict()).max(16).optional(),
}).strict().superRefine((value, ctx) => {
  const ids = new Set(value.nodes.map(node => node.id));
  if (ids.size !== value.nodes.length) ctx.addIssue({ code: 'custom', message: 'A drawing names each part once.' });
  for (const edge of value.edges ?? []) if (!ids.has(edge.from) || !ids.has(edge.to)) ctx.addIssue({ code: 'custom', message: `An arrow names a part that is not in the drawing: ${edge.from} to ${edge.to}.` });
});
const sceneShape = {
  caption: short(160).optional(),
  draw: draw.optional(),
  rows: z.array(z.object({ name: short(60), value: short(160) }).strict()).min(1).max(10).optional(),
  steps: z.array(short(160)).min(1).max(8).optional(),
  html: z.string().trim().min(1).max(32_768).optional(),
  height: z.number().int().min(80).max(720).optional(),
};
const hasPicture = (value: { draw?: unknown; rows?: unknown; steps?: unknown; html?: unknown }) => Boolean(value.draw || value.rows || value.steps || value.html);
/** One scene of the card kit (option `preview`, and the `figure` block of #384). */
export const SceneSchema = z.object(sceneShape).strict().refine(hasPicture, 'A scene needs a drawing, html, steps or rows.');
export const CardPreviewSchema = z.object({ today: SceneSchema, options: z.record(z.string(), SceneSchema) }).strict();
const step = z.object({ id: short(80), actor: short(80).optional(), text: short(800), code: short(1200).optional(), mark: z.enum(['here', 'fork']).optional() }).strict();
/** A question's context block: the card's own (`document.context`), or one part's (`parts[].context`, #384). */
export const QuestionBlockSchema = z.discriminatedUnion('type', [
  z.object({type:z.literal('text'),md:short(3000)}).strict(),
  z.object({type:z.literal('steps'),title:short(120).optional(),steps:z.array(step).min(1).max(12)}).strict(),
  z.object({type:z.literal('code'),lang:short(30),source:short(8000),highlight:z.array(z.number().int().min(1).max(80)).max(80).optional(),ref:z.object({path:short(300),commit:short(80).optional()}).strict().optional()}).strict(),
  z.object({type:z.literal('fallback'),format:short(80),fallback:short(3000)}).strict(),
  // #384: a real object the Board draws itself (shared/card-ref.ts).
  z.object({type:z.literal('ref'),kind:z.enum(REF_KINDS),ref:short(300),range:short(80).optional(),caption:short(200).optional()}).strict(),
  // #384: a drawing from the card scene kit. `when: "<part>=<option>"` (or "<option>" on a card without parts) is the
  // scene that option shows; the figure without `when` is the case with nothing chosen.
  z.object({type:z.literal('figure'),...sceneShape,when:short(161).regex(/^(?:[A-Za-z][\w-]*=)?[^=\s]{1,80}$/).optional()}).strict(),
]).superRefine((block, ctx) => {
  if (block.type === 'figure' && !hasPicture(block)) ctx.addIssue({ code: 'custom', message: 'A figure needs a drawing, html, steps or rows.' });
  if (block.type !== 'ref') return;
  const target = refTarget(block);
  if ('error' in target) ctx.addIssue({ code: 'custom', message: target.error });
});
const part = z.object({
  id: short(80).regex(/^[A-Za-z][\w-]*$/), title: short(100).optional(), ask: short(600),
  options: z.array(z.object({ id: short(80), label: short(240), effect: short(240).optional(), consequence: short(600).optional(), cost: short(200).optional(),
    preview: z.object({ choice: short(161) }).strict().optional(),
    recommended: z.object({ reason: short(600) }).strict().optional(),
    ...optionExtras }).strict()).min(2).max(5).optional(),
  preview: CardPreviewSchema.optional(),
  visualHtml: z.string().trim().min(1).max(32_768).optional(),
  visualCaption: short(160).optional(),
  visualHeight: z.number().int().min(80).max(900).optional(),
  step: short(81).regex(/^[A-Za-z][\w-]*$/).optional(),
  // #384: the context of this question only. The Inbox shows it beside the part on screen, never beside another part.
  context: z.array(QuestionBlockSchema).max(8).optional(),
}).strict();
// Include the part id in every error: tool clients show messages without Zod paths.
export const PartSchema = z.unknown().transform((raw, ctx): QuestionPart => {
  const parsed = part.safeParse(raw);
  const id = typeof raw === 'object' && raw && 'id' in raw ? String(raw.id) : '(unnamed)';
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ code: 'custom', message: `Part "${id}": ${issue.path.join('.')}: ${issue.message}` });
    return z.NEVER;
  }
  const p = parsed.data;
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message: `Part "${id}": ${message}` });
  if (new Set(p.options?.map(o => o.id)).size !== (p.options?.length ?? 0)) fail('Option ids must be unique.');
  if ((p.options?.filter(o => o.recommended).length ?? 0) > 1) fail('Use at most one recommendation.');
  if (p.preview && Object.keys(p.preview.options).some(id => !p.options?.some(option => option.id === id))) fail('preview.options names an option that does not exist.');
  for (const option of p.options ?? []) if (option.preview && option.preview.choice !== `${p.id}=${option.id}`)
    fail(`Option "${option.id}": preview.choice must be "${p.id}=${option.id}".`);
  const prose = [p.title, p.ask, ...(p.options ?? []).flatMap(o => [o.label, o.effect, o.consequence, o.cost, o.recommended?.reason])].filter(Boolean).join(' ');
  if (prose.split(/\s+/).length > 220) fail('Keep the question and its options under 220 words.');
  const steps = p.context?.flatMap(b => b.type === 'steps' ? b.steps.map(s => s.id) : []) ?? [];
  if (new Set(steps).size !== steps.length) fail('context: Step IDs must be unique across blocks.');
  for (const b of p.context ?? []) if (b.type === 'code' && b.source.split('\n').length > 80) fail('context: Code excerpts are limited to 80 lines.');
  return p;
});
export const PartsSchema = z.array(PartSchema).min(2).max(8).superRefine((parts, ctx) => {
  const seen = new Set<string>();
  for (const p of parts) { if (seen.has(p.id)) ctx.addIssue({ code: 'custom', message: `Part "${p.id}": Duplicate part id.` }); seen.add(p.id); }
});
export const PartInputSchema = z.object({ id: short(80), choice: short(80).optional(), text: z.string().max(ANSWER_LIMITS.card).optional(), skip: z.boolean().optional() }).strict();
/** #491: a draft keeps what he pasted, up to the draft cap, so it survives a reload; the answer limit applies at Send. */
export const PartDraftSchema = z.object({ id: short(80), choice: short(80).optional(), text: z.string().max(ANSWER_LIMITS.draft).optional(), skip: z.boolean().optional() }).strict();
export const PartsDraftInputSchema = z.object({ revision: z.number().int().positive(), contentHash: z.string().regex(/^[a-f0-9]{64}$/), part: PartDraftSchema }).strict();

export function partAnswer(part: QuestionPart, input: PartInput): PartAnswer {
  const text = input.text?.trim() ?? '';
  const option = part.options?.find(o => o.id === input.choice);
  if (input.choice && !option || input.skip && (input.choice || text)) throw Error(`Part "${part.id}": Choose an option, write text, or skip.`);
  return { id: part.id, choice: option?.id ?? null, label: option?.label ?? null, text, skipped: input.skip === true };
}
export function completedPart(part: Pick<PartAnswer, 'choice' | 'text' | 'skipped'>): boolean { return Boolean(part.choice || part.text.trim() || part.skipped); }
export function answerParts(parts: QuestionPart[], inputs: PartInput[]): PartAnswer[] {
  const seen = new Set<string>();
  for (const input of inputs) {
    if (!parts.some(p => p.id === input.id)) throw Error(`Part "${input.id}": Unknown part.`);
    if (seen.has(input.id)) throw Error(`Part "${input.id}": Answer each part once.`);
    seen.add(input.id);
  }
  return parts.map(p => {
    const input = inputs.find(i => i.id === p.id);
    if (!input) throw Error(`Part "${p.id}": Answer or skip this part.`);
    const answer = partAnswer(p, input);
    if (!completedPart(answer)) throw Error(`Part "${p.id}": Answer or skip this part.`);
    return answer;
  });
}
export const renderParts = (parts: QuestionPart[], answers: PartAnswer[]) => renderPartAnswers(answers.map((a, i) => ({ id: a.id, ask: parts[i].ask, choice: a.choice, label: a.label, text: a.text, skipped: a.skipped })));

export class QuestionDrafts {
  constructor(private db: DatabaseSync) { db.exec('CREATE TABLE IF NOT EXISTS input_drafts(question_id TEXT PRIMARY KEY, payload TEXT NOT NULL)'); }
  read(r: InputRequest): PartsDraft {
    const row = this.db.prepare('SELECT payload FROM input_drafts WHERE question_id=?').get(r.id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : { revision: r.revision, contentHash: r.contentHash, parts: {}, cleared: [] };
  }
  save(r: InputRequest, draft: PartsDraft) {
    this.db.prepare('INSERT INTO input_drafts VALUES(?,?) ON CONFLICT(question_id) DO UPDATE SET payload=excluded.payload').run(r.id, JSON.stringify(draft));
    return draft;
  }
  revise(old: InputRequest, next: InputRequest) {
    const draft = this.read(old), kept: PartsDraft['parts'] = {};
    const cleared = new Set(draft.cleared);
    for (const [id, value] of Object.entries(draft.parts)) {
      const before = old.document?.parts?.find(p => p.id === id), after = next.document?.parts?.find(p => p.id === id);
      if (before && after && JSON.stringify(before) === JSON.stringify(after)) kept[id] = value;
      else cleared.add(id);
    }
    if (old.document?.parts || next.document?.parts) this.save(next, { revision: next.revision, contentHash: next.contentHash, parts: kept, cleared: [...cleared] });
  }
  clear(id: string) { this.db.prepare('DELETE FROM input_drafts WHERE question_id=?').run(id); }
  /** #449: every stored draft by card id, for « Reprendre où tu t'es arrêté ». */
  all(): { id: string; draft: PartsDraft }[] {
    const rows = this.db.prepare('SELECT question_id, payload FROM input_drafts').all() as { question_id: string; payload: string }[];
    return rows.flatMap(row => { try { return [{ id: row.question_id, draft: JSON.parse(row.payload) as PartsDraft }]; } catch { return []; } });
  }
}
