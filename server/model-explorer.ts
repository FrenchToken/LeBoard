import { z } from 'zod';
import { MODEL_IDS, MODEL_SPECS, MODEL_STEP_HIDES, MODEL_VIEWS, TENSOR_KINDS } from '../shared/model-explorer';

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);
export const ModelStepSchema = z.object({
  id, title: z.string().trim().min(1).max(250), text: z.string().trim().min(1).max(8000),
  target: z.enum(TENSOR_KINDS), view: z.enum(MODEL_VIEWS),
  layer: z.number().int().nonnegative().optional(), head: z.number().int().nonnegative().optional(),
  prediction: z.string().trim().min(1).max(1000).optional(),
  hides: z.array(z.enum(MODEL_STEP_HIDES)).max(MODEL_STEP_HIDES.length).optional(),
}).strict();

export const ModelExplorerContextSchema = z.object({
  lessonId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/), step: id, block: z.enum(TENSOR_KINDS), model: z.enum(MODEL_IDS),
  layer: z.number().int().nonnegative(), head: z.number().int().nonnegative(),
}).strict().superRefine((context, ctx) => {
  const spec = MODEL_SPECS[context.model];
  if (context.layer >= spec.layers || context.head >= spec.queryHeads || context.block === 'mlp-gate' && spec.architecture !== 'llama')
    ctx.addIssue({ code: 'custom', message: 'The selected block is outside the model.' });
});
