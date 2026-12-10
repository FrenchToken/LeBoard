export const CLAUDE_MODELS = ['claude-opus-5-5','claude-sonnet-5-5','claude-haiku-5-5','claude-fable-5-1'] as const;
export const CODEX_MODELS = ['gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna'] as const;
export const MODEL_EFFORTS = ['low','medium','high','xhigh','max'] as const;
export type ClaudeModel = typeof CLAUDE_MODELS[number];
export type CodexModel = typeof CODEX_MODELS[number];
export type ModelId = ClaudeModel | CodexModel;
export type ModelEffort = typeof MODEL_EFFORTS[number];
export interface ModelSettings {model:ModelId;effort:ModelEffort|null}
export interface ModelSelectionInput {model?:ModelId;effort?:ModelEffort}
/** model/effort are frozen launch arguments. reportedModel is provider evidence, not an inferred value. */
export interface ModelExecution extends ModelSettings {reportedModel:string|null}
/** The Claude model that replaces each Codex model when no ChatGPT login is available (15/11). Bulk reading stays on the small model. */
export const CLAUDE_FOR_CODEX: Readonly<Record<CodexModel, ClaudeModel>> = Object.freeze({
  'gpt-6-luna': 'claude-haiku-5-5', 'gpt-6.1-sol': 'claude-sonnet-5-5', 'gpt-6-sol': 'claude-sonnet-5-5', 'gpt-6-astra': 'claude-opus-5-5',
});
export const isCodexModel = (model: string): model is CodexModel => (CODEX_MODELS as readonly string[]).includes(model);
export const providerOfModel = (model: ModelId): 'claude' | 'codex' => isCodexModel(model) ? 'codex' : 'claude';
