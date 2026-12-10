import type { InputRequest } from '../../shared/attention';
import { documentOf, type AnswerFields, type Draft } from './attention';

export function plainDraftAnswer(request: InputRequest, draft: Draft): { fields: AnswerFields | null; noteNeeded: boolean } {
  const doc = documentOf(request);
  const options = doc ? doc.options ?? [] : request.options;
  const choice = options.find(option => option.id === draft.choice);
  const steps = doc?.context?.flatMap(block => block.type === 'steps' ? block.steps : []) ?? [];
  const fields: AnswerFields = {};
  if (choice) fields.choice = choice.id;
  if (draft.step && doc?.accepts.step && steps.some(step => step.id === draft.step)) fields.step = draft.step;
  if ((doc ? doc.accepts.text : request.allowText || !options.length) && draft.text.trim()) fields.text = draft.text.trim();
  if (doc?.accepts.code && draft.code.trim()) fields.code = draft.code;
  const noteNeeded = Boolean(choice && 'needsNote' in choice && choice.needsNote && !fields.text);
  const ready = !noteNeeded && draft.text.length <= 8000 && draft.code.length <= 8000 && Object.keys(fields).length > 0;
  return { fields: ready ? fields : null, noteNeeded };
}
