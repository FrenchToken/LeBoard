import type { InputRequest } from '../../shared/attention';
import type { OutlineQuestion } from '../../shared/page-outline';
import { linkedPageIds, linkedStep } from './pageQuestions';

export function pageOutlineQuestions(requests: InputRequest[], pageId: string): OutlineQuestion[] {
  return requests.flatMap(request => request.document?.parts
    ? linkedPageIds(request).length === 1 ? request.document.parts.flatMap(part => part.step ? [{ id: `${request.id}:${part.id}`, requestId: request.id, partId: part.id, step: part.step, text: part.title ?? part.ask,
      answered: Boolean(request.answer?.parts?.some(answer => answer.id === part.id && !answer.skipped)) }] : []) : []
    : linkedStep(request, pageId) ? [{ id: request.id, requestId: request.id, step: linkedStep(request, pageId)!, text: request.document?.title ?? request.text, answered: Boolean(request.answer) }] : []);
}
