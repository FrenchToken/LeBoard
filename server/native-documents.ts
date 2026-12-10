import { OUTPUT_KINDS } from '../shared/page-notes';
import { AssumesSchema } from './concept-assumes';
import { z } from 'zod';
import { extname } from 'node:path';
import type { NativeDocument } from '../shared/native-documents';
import type { ArtifactDetail, ArtifactQuestion, QuestionAidState } from '../shared/artifacts';
import { MODEL_IDS, MODEL_SPECS, MODEL_VIEWS } from '../shared/model-explorer';
import { ModelStepSchema } from './model-explorer';

const words = (max: number) => z.string().trim().min(1).max(max);
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const questionId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
export const documentPath = z.string().min(1).max(240).refine(value =>
  !/[\\?#:%]/.test(value) && !value.startsWith('/') && !value.split('/').some(part => !part || part === '.' || part === '..'));
const dimensions = { width: z.number().int().positive().max(32_768), height: z.number().int().positive().max(32_768) };
const caption = z.string().max(8_000).optional();
const semanticObservation = z.object({
  obsId: z.string().trim().min(1).max(160),
  key: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(200),
  series: z.string().trim().min(1).max(120).optional(),
  rect: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().positive().max(1),
    h: z.number().positive().max(1),
  }).strict().optional(),
  metrics: z.record(z.string(), z.union([z.string().max(200), z.number().finite()])).optional(),
  imageSrc: z.string().max(400).optional(),
  imageWidth: z.number().int().positive().max(16_384).optional(),
  imageHeight: z.number().int().positive().max(16_384).optional(),
  annotations: z.array(z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().positive(),
    h: z.number().positive(),
    label: z.string().max(120).optional(),
  }).strict()).max(120).optional(),
}).strict();
const semanticFields = {
  dataVersion: z.string().trim().min(1).max(160).optional(),
  observations: z.array(semanticObservation).max(200).optional(),
};
const block = { id, requiresFeedbackFor: z.union([questionId, z.array(questionId).min(1).max(40)]).optional() };

const BlockSchema = z.discriminatedUnion('type', [
  // #409: the Library tree topics this section teaches (checked by the board_document route).
  z.object({ ...block, type: z.literal('heading'), level: z.union([z.literal(2), z.literal(3)]), text: words(500), teaches: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/)).min(1).max(6).optional(),
    // Written by the Board only (server/concept-teaches.ts, stampHeadings): what each teaches id named at that revision.
    teachesTopics: z.record(z.string(), z.object({ topic: z.string().nullable(), tree: z.string().nullable() }).strict()).optional() }).strict(),
  z.object({ ...block, type: z.literal('text'), markdown: words(200_000) }).strict(),
  z.object({ ...block, type: z.literal('aside'), markdown: words(600), anchor: id.optional() }).strict(),
  z.object({ ...block, type: z.literal('image'), src: documentPath, ...dimensions, alt: z.string().max(4_000), decorative: z.boolean().optional(), caption, wide: z.boolean().optional(), ...semanticFields }).strict(),
  z.object({ ...block, type: z.literal('video'), src: documentPath, ...dimensions, mime: z.enum(['video/mp4', 'video/webm']), poster: documentPath.optional(), duration: z.number().positive().optional(),
    captions: z.array(z.object({ src: documentPath, lang: words(35), label: words(100), default: z.boolean().optional() }).strict()).max(20),
    scenes: z.array(z.object({ id, title: words(250), start: z.number().nonnegative(), end: z.number().positive().optional() }).strict()).max(500).optional(),
    caption, description: z.string().max(30_000).optional(), wide: z.boolean().optional() }).strict(),
  z.object({ ...block, type: z.literal('question'), questionId }).strict(),
  z.object({ ...block, type: z.literal('aid'), questionId, stage:z.enum(['hint1','hint2','solution']) }).strict(),
  z.object({ ...block, type: z.literal('model3d'), title: words(300), model: z.enum(MODEL_IDS), layout: z.enum(['inline', 'lesson']).optional(), view: z.enum(MODEL_VIEWS).optional(), steps: z.array(ModelStepSchema).min(1).max(64).optional() }).strict(),
  z.object({ ...block, type: z.literal('interactive'), entry: documentPath, title: words(300), minHeight: z.number().int().min(80).max(1600), maxHeight: z.number().int().min(80).max(6000), aspect: z.number().positive().max(20).optional(), caption, wide: z.boolean().optional(), ...semanticFields,
    fallback: z.object({ text: words(30_000), image: documentPath.optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional() }).strict() }).strict(),
  z.object({ ...block, type: z.literal('original'), reason: z.enum(['script-rendered','layout','unregistered-input','math','external-embed']), text: words(100_000), anchor: z.string().max(200).optional() }).strict(),
]);

export const NativeDocumentSchema = z.object({
  schema: z.literal('master-board.document/1'), lang: z.string().regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/), lead: z.string().max(8_000).optional(), assumes: AssumesSchema.optional(), outputKind: z.enum(OUTPUT_KINDS).optional(),
  blocks: z.array(BlockSchema).min(1).max(400),
  source: z.object({ entry: documentPath, fromRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(), convertedAt: z.string().datetime(), converter: words(100),
    coverage: z.object({ sourceChars: z.number().int().nonnegative(), placedChars: z.number().int().nonnegative() }).strict() }).strict().optional(),
}).strict().superRefine((doc, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  const blockIds = new Set(doc.blocks.map(b => b.id));
  if (blockIds.size !== doc.blocks.length) fail('Duplicate document block ID.');
  const questions = doc.blocks.flatMap(b => b.type === 'question' ? [b.questionId] : []);
  if (new Set(questions).size !== questions.length) fail('A question is placed more than once.');
  if (doc.source && doc.source.coverage.sourceChars !== doc.source.coverage.placedChars) fail('The conversion report contains unmapped source text.');
  for (const b of doc.blocks) {
    if (b.type === 'model3d') {
      const spec = MODEL_SPECS[b.model];
      if (new Set(b.steps?.map(step => step.id)).size !== (b.steps?.length ?? 0)) fail('Duplicate model step ID.');
      for (const step of b.steps ?? []) {
        if ((step.layer ?? 0) >= spec.layers || (step.head ?? 0) >= spec.queryHeads || step.target === 'mlp-gate' && spec.architecture !== 'llama'
          || step.view === 'head' && !['q','k','v','scores'].includes(step.target) || step.view === 'layer' && step.target === 'scores') fail('A lesson step is outside the model.');
      }
    }
    if (b.type === 'aside' && b.anchor !== undefined && !blockIds.has(b.anchor)) fail(`Aside ${b.id} references an unknown block anchor: ${b.anchor}`);
    if (b.type === 'question' && b.requiresFeedbackFor) fail('A question cannot be hidden behind feedback.');
    if (b.type === 'image' && !b.alt.trim() && !b.decorative) fail('An image needs alternative text.');
    if (b.type === 'interactive' && b.maxHeight < b.minHeight) fail('The figure height bounds are inverted.');
    if (b.type === 'video') {
      if (!b.captions.length && !b.description?.trim()) fail('A video needs captions or a text description.');
      if (b.captions.filter(track => track.default).length > 1) fail('A video has multiple default caption tracks.');
      const scenes = b.scenes ?? [];
      if (new Set(scenes.map(s => s.id)).size !== scenes.length) fail('Duplicate video scene ID.');
      for (const [i, scene] of scenes.entries()) {
        if (i && scene.start < scenes[i - 1].start || scene.end !== undefined && scene.end <= scene.start
          || b.duration !== undefined && (scene.start > b.duration || scene.end !== undefined && scene.end > b.duration + 0.1)) fail('Invalid video scene range.');
      }
    }
  }
});

/** Validate declared local references against this exact immutable bundle. No network or HTML execution. */
export function validateNativeDocument(value: unknown, files: ReadonlySet<string>, questionIds: ReadonlySet<string>): NativeDocument {
  const doc = NativeDocumentSchema.parse(value);
  const asset = (path: string, extensions: string[]) => {
    if (!files.has(path) || !extensions.includes(extname(path).toLowerCase())) throw new Error(`Document asset unavailable: ${path}`);
  };
  const images = ['.svg','.png','.jpg','.jpeg','.webp','.gif'];
  if (doc.source) asset(doc.source.entry, ['.html']);
  for (const b of doc.blocks) {
    const gates = Array.isArray(b.requiresFeedbackFor) ? b.requiresFeedbackFor : b.requiresFeedbackFor ? [b.requiresFeedbackFor] : [];
    if (gates.some(gate => !questionIds.has(gate))) throw new Error('The worked material references an unknown question.');
    if ((b.type === 'question' || b.type === 'aid') && !questionIds.has(b.questionId)) throw new Error(`Unregistered document question: ${b.questionId}`);
    if (b.type === 'text' || b.type === 'aside') {
      let fence: string | null = null;
      for (const line of b.markdown.split('\n')) {
        const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
        if (marker) { if (!fence) fence = marker[1]; else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null; continue; }
        if (fence) continue;
        const prose = line.replace(/(`+).*?\1/g, '');
        if (/^\s{0,3}#{1,6}\s/.test(prose) || /!\[[^\]]*\]\(/.test(prose) || /<\/?(?:script|style|iframe|html|body|h[1-6]|img)\b[^>]*>/i.test(prose))
          throw new Error('Use native heading and image blocks; raw HTML is not document prose.');
        for (const match of prose.matchAll(/\]\(asset:([^)]*)\)/g)) {
          const path = documentPath.parse(decodeURIComponent(match[1]));
          if (!files.has(path)) throw new Error(`Document link unavailable: ${path}`);
        }
      }
    }
    if (b.type === 'image') asset(b.src, images);
    if (b.type === 'video') {
      asset(b.src, [b.mime === 'video/mp4' ? '.mp4' : '.webm']);
      if (b.poster) asset(b.poster, images);
      b.captions.forEach(track => asset(track.src, ['.vtt']));
    }
    if (b.type === 'interactive') { asset(b.entry, ['.html']); if (b.fallback.image) asset(b.fallback.image, images); }
  }
  return doc;
}

/** Reading context, never a draft or a hidden worked solution. References remain untrusted source data. */
export function nativeReviewedQuestions(detail: ArtifactDetail): Set<string> {
  return new Set(detail.questions.filter(question => detail.attempts.some(attempt =>
    attempt.questionId === question.id && (question.revision ? attempt.questionRevision === question.revision : attempt.revision === detail.artifact.revision)
    && attempt.reviews.some(review => review.status === 'completed'))
    && (!detail.aids?.some(a=>a.questionId===question.id) || detail.aids.some(a=>a.questionId===question.id&&a.stage==='solution'))).map(question => question.id));
}

export const AID_STAGES = ['locked','hint1','hint2','solution'] as const;
/** This projection is used before either UI JSON or general assistant context leaves the store. */
export function projectNativeAids(document:NativeDocument|null,questions:ArtifactQuestion[],aids:QuestionAidState[]){
  const lockedAidBlocks:NonNullable<ArtifactDetail['lockedAidBlocks']>=[];
  if(!document)return {document,lockedAidBlocks};
  const byQuestion=new Map(questions.map(q=>[q.id,q])),states=new Map(aids.map(a=>[a.questionId,a]));
  const blocks:NativeDocument['blocks']=[];
  for(const block of document.blocks){
    if(block.type==='aid'){
      const q=byQuestion.get(block.questionId),state=states.get(block.questionId);
      if(!q?.guidance)throw new Error('ARTIFACT_AID_CONTENT_REQUIRED');
      if(AID_STAGES.indexOf(state?.stage??'locked')<AID_STAGES.indexOf(block.stage)){
        lockedAidBlocks.push({id:block.id,questionId:block.questionId,stage:block.stage});continue;
      }
      blocks.push({type:'text',id:block.id,markdown:q.guidance[block.stage]});continue;
    }
    const gates=Array.isArray(block.requiresFeedbackFor)?block.requiresFeedbackFor:block.requiresFeedbackFor?[block.requiresFeedbackFor]:[];
    if(gates.some(id=>byQuestion.get(id)?.guidance&&states.get(id)?.stage!=='solution'))continue;
    const remaining=gates.filter(id=>!byQuestion.get(id)?.guidance);
    if(gates.length!==remaining.length){const {requiresFeedbackFor,...visible}=block;blocks.push({...visible,...(remaining.length?{requiresFeedbackFor:remaining}:{})});}
    else blocks.push(block);
  }
  return {document:{...document,blocks},lockedAidBlocks};
}

export function nativeDocumentExcerpt(document: NativeDocument | null | undefined, limit = 20_000, reviewed = new Set<string>()): string | null {
  if (!document) return null;
  const parts = document.lead ? [document.lead] : [];
  for (const block of document.blocks) {
    const gates = Array.isArray(block.requiresFeedbackFor) ? block.requiresFeedbackFor : block.requiresFeedbackFor ? [block.requiresFeedbackFor] : [];
    if (gates.some(gate => !reviewed.has(gate))) continue;
    switch (block.type) {
      case 'heading': parts.push(block.text); break;
      case 'text': case 'aside': parts.push(block.markdown); break;
      case 'image': parts.push([block.alt, block.caption].filter(Boolean).join('\n')); break;
      case 'video': parts.push([block.description, block.caption, ...(block.scenes ?? []).map(scene => scene.title)].filter(Boolean).join('\n')); break;
      case 'interactive': parts.push([block.title, block.caption, block.fallback.text].filter(Boolean).join('\n')); break;
      case 'model3d': parts.push([block.title, MODEL_SPECS[block.model].name, ...(block.steps ?? []).flatMap(step => [step.title, step.text])].join('\n')); break;
      case 'original': parts.push(block.text); break;
      case 'question': break;
    }
  }
  const text = parts.join('\n\n');
  return text.length > limit ? text.slice(0, limit) + '\n[Document excerpt truncated]' : text;
}
