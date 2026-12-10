import { createContext, type ReactNode } from 'react';
import type { InputRequest } from '../../shared/attention';

/** Presentation shared by the existing forms. Delivery and draft ownership stay unchanged. */
export const InboxCardContext = createContext<{
  activePart: string | null;
  /** Under the options of the question on screen: its text blocks, then its picture when the right pane does not hold it (#367). */
  figure?: ReactNode;
  /** The card places the preview scene and the content blocks itself (#367): the form draws only the options and the note. */
  placesPicture?: boolean;
  onAnswered: (request: InputRequest) => void;
  /** Hovered option id in the left column, used to live-preview visuals and highlight the Visual Decision Matrix. */
  hoveredChoice?: string | null;
  onHoverChoice?: (optionId: string | null) => void;
} | null>(null);

export const InboxActionHost = createContext<HTMLElement | null>(null);

export const InboxStateHost = createContext<HTMLElement | null>(null);
