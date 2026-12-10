import { createContext } from 'react';
import type { QuestionOption, QuestionPart } from '../../shared/attention';

export const LivePartsContext = createContext<{
  focus: (part: QuestionPart) => void;
  /** `show` is the explicit "Show on the page" request: it always scrolls the reader to the step. */
  preview: (part: QuestionPart, option?: QuestionOption, show?: boolean) => void;
} | null>(null);
