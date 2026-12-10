import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS, type ModelId, type ModelSettings, type ModelSelectionInput, type ModelEffort } from '../shared/model-settings';
import type { CompanionProvider } from '../shared/companion';

export const ModelIdSchema=z.enum([...CLAUDE_MODELS,...CODEX_MODELS]);
export const ModelEffortSchema=z.enum(MODEL_EFFORTS);
export const ClaudeSettingsSchema=z.object({model:z.enum(CLAUDE_MODELS).optional(),effort:ModelEffortSchema.nullable().optional()}).strict();
export const ModelSelectionSchema=z.object({model:ModelIdSchema.optional(),effort:ModelEffortSchema.optional()}).strict();
export class ModelSettingsError extends Error {readonly status=400;constructor(readonly code:string){super(code);}}
export const modelsFor=(provider:CompanionProvider):readonly ModelId[]=>provider==='claude'?CLAUDE_MODELS:CODEX_MODELS;
export function selectModelSettings(provider:CompanionProvider,defaults:ModelSettings,input:ModelSelectionInput):ModelSettings{
  const selected=ModelSelectionSchema.parse({...(input.model===undefined?{}:{model:input.model}),...(input.effort===undefined?{}:{effort:input.effort})});
  const model=selected.model??defaults.model,effort=selected.effort??defaults.effort;
  if(!modelsFor(provider).includes(model))throw new ModelSettingsError('MODEL_PROVIDER_MISMATCH');
  return {model,effort};
}
function settings(path:string):Record<string,unknown>{try{const value=JSON.parse(readFileSync(path,'utf8'));return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}}
const effort=(value:unknown):ModelEffort|null=>ModelEffortSchema.safeParse(value).success?value as ModelEffort:null;
export function defaultModelSettings(home:string,provider:CompanionProvider):ModelSettings{
  // Owner's Board default is independent of the current interactive Codex CLI setting.
  if(provider==='codex')return {model:'gpt-6.1-sol',effort:'xhigh'};
  const config=settings(join(home,'.claude','settings.json'));
  const aliases:Record<string,ModelId>={opus:'claude-opus-5-5',sonnet:'claude-sonnet-5-5',haiku:'claude-haiku-5-5',fable:'claude-fable-5-1'};
  const raw=typeof config.model==='string'?config.model.replace(/\[1m\]$/,''):'';
  const model=modelsFor('claude').includes(raw as ModelId)?raw as ModelId:aliases[raw]??'claude-opus-5-5';
  return {model,effort:effort(config.effortLevel)};
}
export function personalDefaultEffort(home:string,directory:string):ModelEffort|null{
  // No explicit effort means the existing native default. Do not invent a historical effort value.
  return effort(process.env.CLAUDE_CODE_EFFORT_LEVEL)??effort(settings(join(directory,'settings.json')).effortLevel)??defaultModelSettings(home,'claude').effort;
}
