import { filePeekRequest } from '../shared/source-peek';
import { z } from 'zod';
const text = (max = 3000) => z.string().trim().min(1).max(max);
const highlight = z.array(z.number().int().min(1).max(160)).max(160).optional();
const reference = z.object({ title:text(160), url:text(1000).refine(value => /^https?:\/\//.test(value) || filePeekRequest(value) !== null || /^\/(?:bibliotheque|library|sources|artifacts)\//.test(value), 'Use a source URL.'), checked:z.string().date(), note:text(600), author:text(160).optional(), quote:text(300).optional(), sourceId:text(160).optional() }).strict();
/** The block shapes. `extra` adds fields a card's own blocks have and a decision lens does not (#367: `part`). */
const blockVariants = <T extends z.ZodRawShape>(extra: T) => [
  z.object({ type:z.literal('text'), text:text(6000), ...extra }).strict(),
  z.object({ type:z.enum(['code','prompt']), text:text(12000), language:text(40).optional(), highlight, ...extra }).strict(),
  z.object({ type:z.literal('samples'), samples:z.array(z.object({ title:text(160), text:text(6000), highlight }).strict()).min(2).max(3), ...extra }).strict(),
  z.object({ type:z.literal('table'), columns:z.array(text(160)).min(1).max(8), rows:z.array(z.array(z.string().max(1000)).max(8)).min(1).max(30), ...extra }).strict(),
  z.object({ type:z.literal('bars'), metric:text(120), unit:text(40), max:z.number().positive().finite(), rows:z.array(z.object({ label:text(160), value:z.number().nonnegative().finite().nullable(), worst:z.number().nonnegative().finite().optional() }).strict()).min(1).max(8), evidence:z.object({ command:text(1000), date:z.string().date() }).strict().optional(), ...extra }).strict(),
  z.object({ type:z.literal('diagram'), nodes:z.array(z.object({ id:text(40), label:text(120), state:z.enum(['same','new','removed']).optional() }).strict()).min(1).max(6), edges:z.array(z.object({ from:text(40), to:text(40), maxLoops:z.number().int().min(1).max(100).optional() }).strict()).max(12), ...extra }).strict(),
  z.object({ type:z.literal('html'), html:text(32768), caption:text(200), height:z.number().int().min(80).max(720).optional(), ...extra }).strict(),
  z.object({ type:z.literal('references'), items:z.array(reference).min(1).max(8), ...extra }).strict(),
] as const;
const ContentBlockShape = z.discriminatedUnion('type', [...blockVariants({})]);
const checkBlock = (block: z.infer<typeof ContentBlockShape>, ctx: z.RefinementCtx) => {
  const fail = (message:string) => ctx.addIssue({ code:'custom', message });
  if (block.type === 'table' && block.rows.some(row => row.length !== block.columns.length)) fail('Each row needs one cell per column.');
  if (block.type === 'bars') for (const row of block.rows) {
    if (row.value !== null && !block.evidence) fail('Measured numbers need a command and date. Use null for not measured.');
    if ((row.worst ?? row.value ?? 0) > block.max || row.value !== null && (row.value > block.max || row.worst !== undefined && row.worst < row.value)) fail('Bars must fit the shared scale and worst must follow best.');
  }
  if (block.type === 'diagram') {
    const ids = new Set(block.nodes.map(n => n.id));
    if (ids.size !== block.nodes.length || block.edges.some(e => !ids.has(e.from) || !ids.has(e.to))) fail('Each arrow needs two named nodes.');
  }
  for (const excerpt of block.type === 'samples' ? block.samples : block.type === 'code' || block.type === 'prompt' ? [block] : [])
    if (excerpt.highlight?.some(n => n > excerpt.text.split('\n').length)) fail('Highlighted lines must exist.');
};
export const ContentBlockSchema = ContentBlockShape.superRefine(checkBlock);
/** A card's own content block: the same shapes, plus the part it belongs to (#367, shared/card-picture.ts). */
export const QuestionContentBlockSchema = z.discriminatedUnion('type', [...blockVariants({ part: z.string().trim().min(1).max(80).regex(/^[A-Za-z][\w-]*$/).optional() })]).superRefine(checkBlock);
/**
 * #595: a study (document.decision) has 2 to 4 options in all, « Keep today » included. Four columns is what the Inbox keeps
 * side by side at 1291 px in the List view (about 740 px for the card); a fifth would stack or be cut.
 */
export const DECISION_OPTIONS = { min: 2, max: 4,
  rule: 'A decision comparison (document.decision) needs 2 to 4 options in all, « Keep today » included, and no parts: 4 columns is what stays side by side at 1291 px.' } as const;
export const DecisionCardSchema = z.object({
  scenario:text(1000),
  lenses:z.array(z.object({ id:text(80), title:text(120), kind:z.enum(['mechanism','tradeoff','risk','bench','references','other']), cells:z.array(z.object({ optionId:text(80), summary:text(120), blocks:z.array(ContentBlockSchema).min(1).max(8) }).strict()).min(DECISION_OPTIONS.min, DECISION_OPTIONS.rule).max(DECISION_OPTIONS.max, DECISION_OPTIONS.rule) }).strict()).min(3).max(10),
  timing:ContentBlockSchema.transform((block, ctx) => { if (block.type === 'bars') return block; ctx.addIssue({ code:'custom', message:'Timing uses bars.' }); return z.NEVER; }).optional(),
  agentView:z.object({ pick:text(80), reason:text(800), options:z.array(z.object({ optionId:text(80), text:text(600) }).strict()).min(DECISION_OPTIONS.min, DECISION_OPTIONS.rule).max(DECISION_OPTIONS.max, DECISION_OPTIONS.rule) }).strict(),
}).strict().superRefine((card, ctx) => {
  const fail = (message:string) => ctx.addIssue({ code:'custom', message });
  if (card.timing && card.timing.type !== 'bars') fail('Timing uses one shared bar scale.');
  if (new Set(card.lenses.map(l => l.id)).size !== card.lenses.length) fail('Lens IDs must be unique.');
  for (const kind of ['mechanism','tradeoff','risk']) if (!card.lenses.some(l => l.kind === kind)) fail(`Include the ${kind} lens.`);
  const scales = new Map<string, string>();
  for (const lens of card.lenses) for (const cell of lens.cells) for (const block of cell.blocks) if (block.type === 'bars') {
    const scale = `${block.max}:${block.unit}`, previous = scales.get(block.metric);
    if (previous && previous !== scale) fail('The same metric needs the same scale in every option.');
    scales.set(block.metric, scale);
  }
});
export const DecisionInteractionSchema = z.object({ opened:z.array(text(80)).max(10), openedBeforeChoice:z.array(text(80)).max(10), pickedBeforeReveal:z.boolean(), revealed:z.boolean() }).strict();
