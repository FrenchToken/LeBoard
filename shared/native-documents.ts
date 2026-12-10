import type { ModelId, ModelStep, ModelView } from './model-explorer';
import type { SemanticObservation } from './artifact-probes';

export const NATIVE_DOCUMENT_SCHEMA = 'master-board.document/1';

/** Relative path inside the same immutable bundle: no scheme, no leading `/`, no `..`. */
export type BundlePath = string;
/** `^[a-z0-9][a-z0-9-]{0,63}$`, unique in the document; kept across revisions when the content corresponds (anchors, resume). */
export type BlockId = string;

export interface NativeDocument {
  schema: typeof NATIVE_DOCUMENT_SCHEMA;
  /** BCP 47 language of the content, set on the article. */
  lang: string;
  /** One short paragraph under the page title. The title itself is the manifest's; no `h1` in blocks. */
  lead?: string;
  /** #497 phase 3: what the document assumes he already knows (tree topic ids, degrees 0 to 4). The reader shows « Written for ». */
  assumes?: { concept: string; degree: 0 | 1 | 2 | 3 | 4 }[];
  /** What the maker declared the document is, for routing his feedback (OUTPUT_KINDS). Absent: the Board derives it. */
  outputKind?: import('./page-notes').OutputKind;
  blocks: DocumentBlock[];
  /** Present when the document was converted from an original kept in this bundle. */
  source?: DocumentSource;
}

export interface DocumentSource {
  /** The original entry kept unchanged in this bundle, opened only as "Original layout". */
  entry: BundlePath;
  fromRevision?: string;
  convertedAt: string;
  converter: string;
  /** Normalized source text characters, and how many landed in a block. Publishing requires equality. */
  coverage: { sourceChars: number; placedChars: number };
}

export type DocumentBlock =
  (HeadingBlock | TextBlock | AsideBlock | ImageBlock | VideoBlock | QuestionBlock | AidBlock | InteractiveBlock | Model3DBlock | OriginalBlock) & {
    /** Worked material appears only after feedback on this same question, never from an older scenario. */
    requiresFeedbackFor?: string | string[];
  };

/** Sections: the contents list, anchors and the resume position. */
export interface HeadingBlock { type: 'heading'; id: BlockId; level: 2 | 3; text: string; /** #409: Library tree topics this section teaches. */ teaches?: string[];
  /** #409: written by the Board: what each teaches id named at this revision, and the tree revision. */ teachesTopics?: Record<string, { topic: string | null; tree: string | null }> }

/**
 * Prose, lists, tables, code and quotes, in the Board's Markdown subset.
 * Rejected inside: headings (use a heading block), images, raw HTML.
 */
export interface TextBlock { type: 'text'; id: BlockId; markdown: string }

/** A short margin note: 1–600 characters of the TextBlock Markdown subset, optionally anchored to a block in this document. */
export interface AsideBlock { type: 'aside'; id: BlockId; markdown: string; anchor?: BlockId }

interface Measured { width: number; height: number }

export interface ImageBlock extends Measured {
  type: 'image'; id: BlockId; src: BundlePath;
  /** Required; empty only when `decorative` is true. */
  alt: string; decorative?: boolean;
  caption?: string; wide?: boolean;
  /** Optional semantic data version + observation regions for 0 ms pixel -> obsId[] lasso. */
  dataVersion?: string;
  observations?: SemanticObservation[];
}

export interface VideoBlock extends Measured {
  type: 'video'; id: BlockId; src: BundlePath; mime: 'video/mp4' | 'video/webm';
  poster?: BundlePath;
  duration?: number;
  /** WebVTT files; the transcript is built from the default track's cues. */
  captions: { src: BundlePath; lang: string; label: string; default?: boolean }[];
  /** Replayable ranges, in seconds, ordered, within the video's duration. */
  scenes?: { id: string; title: string; start: number; end?: number }[];
  caption?: string;
  /** Required when there are no captions: what the video shows, as text. */
  description?: string;
  wide?: boolean;
}

/** A registered question, placed in the narrative. Prompt, reference and fingerprint stay in the manifest. */
export interface QuestionBlock { type: 'question'; id: BlockId; questionId: string }
/** Private content stays in the manifest. The server materializes authorized aids as TextBlock. */
export interface AidBlock { type:'aid'; id:BlockId; questionId:string; stage:'hint1'|'hint2'|'solution' }

/** Native, offline model explorer. Authors supply lesson steps; the Board supplies geometry and model dimensions. */
export interface Model3DBlock {
  type: 'model3d'; id: BlockId; title: string; model: ModelId;
  layout?: 'inline' | 'lesson'; view?: ModelView; steps?: ModelStep[];
}

/**
 * A figure that truly needs script: its own small HTML file in the bundle,
 * framed alone (`sandbox="allow-scripts"`), loaded with `?theme=light|dark&lang=..&boardFigureToken=..`.
 * Inbound message, the only one: `{ protocol: 'master-board.figure/1', type: 'size', token: string, height: number }`,
 * clamped to [minHeight, maxHeight] only (maxHeight <= 6000), never to the viewport.
 * The module shares the page reading scroll. No drafts, answers, position or navigation.
 */
export interface InteractiveBlock {
  type: 'interactive'; id: BlockId; entry: BundlePath;
  /** Accessible name of the frame, and the figure's visible label. */
  title: string;
  minHeight: number; maxHeight: number;
  /** width / height, reserving space before load. */
  aspect?: number;
  caption?: string; wide?: boolean;
  /** Optional semantic data version + observation registry for 0 ms pixel -> obsId[] lasso. */
  dataVersion?: string;
  observations?: SemanticObservation[];
  /** Shown before load, on failure, in print and to screen readers. `text` is required. */
  fallback: { text: string; image?: BundlePath; width?: number; height?: number };
}

/**
 * A part of the original that has no faithful native form yet: kept at its
 * place with its extracted text, never dropped. Read as "Shown as in the original".
 */
export interface OriginalBlock {
  type: 'original'; id: BlockId;
  reason: 'script-rendered' | 'layout' | 'unregistered-input' | 'math' | 'external-embed';
  /** The section's exact extracted text. */
  text: string;
  /** Fragment in `source.entry` that opens the original at this place. */
  anchor?: string;
}
