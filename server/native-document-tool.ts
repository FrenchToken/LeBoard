import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { z } from 'zod';
import type { DocumentBlock, NativeDocument } from '../shared/native-documents';
import { ownRun, sectionPrints, sectionRange, isTextSection, type SectionEdit } from '../shared/native-document-sections';
import { OUTPUT_KIND_UNKNOWN, isOutputKind, type OutputKind } from '../shared/page-notes';
import { PAGE_ORIGINS } from '../shared/pages';
import { ArtifactError, artifactId, type ArtifactStore } from './artifacts';
import { prepareRegistration, RegistrationError } from './artifact-registration';
import { documentPath, NativeDocumentSchema, validateNativeDocument } from './native-documents';
import { AssumesSchema, assumesProblem } from './concept-assumes';
import { headingTeaches, stampHeadings, teachesProblem, tooManyProblem, type TeachesContext } from './concept-teaches';
import { OWNER_TEXT_BODY_MAX, freshBlockId, holds, isIsland, newPassages, restorePassage, type OwnerWords } from '../shared/owner-words';

/*
 * board_document (#314): an agent writes a native Board document (wiki entries, course notes) through MCP,
 * through the same registry as the register CLI (ArtifactStore.register). It publishes the whole document,
 * replaces one section by its heading id with the revision it read, or reads it back. Each changed section
 * records who changed it and when. The owner edits a text section on the Board through the same path.
 */

export class NativeDocumentError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 404 | 409 = 400, readonly detail: Record<string, unknown> = {}) { super(message); }
}

export type DocumentSource = { provider: 'claude' | 'codex' | 'gemini' | 'cli'; sessionId: string | null };

const MAX_BYTES = 8 * 1024 * 1024;
/** #615: the largest body of his text save (`POST /api/artifacts/:id/text`): the document's own limit. */
export const DOCUMENT_TEXT_BODY_MAX = OWNER_TEXT_BODY_MAX;
const IMAGES = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
const ASSET_TYPES = [...IMAGES, '.html', '.vtt', '.mp4', '.webm'];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const Asset = z.object({ path: documentPath, text: z.string().max(MAX_BYTES).optional(), base64: z.string().max(MAX_BYTES * 2).optional() }).strict()
  .refine(asset => (asset.text === undefined) !== (asset.base64 === undefined), 'Give each asset exactly one of text or base64.');

export const DocumentPublishSchema = z.object({
  action: z.literal('publish'),
  id: artifactId.optional(),
  title: z.string().trim().min(1).max(180),
  project: slug.optional(),
  topics: z.array(z.string().min(1).max(160)).max(12).optional(),
  purpose: z.enum(['explain', 'teach', 'consolidate']).default('teach'),
  origin: z.enum(PAGE_ORIGINS).default('work'),
  summary: z.string().max(3000).optional(),
  document: z.unknown(),
  // #497 phase 3: what the document assumes he knows. Omitted: the replaced revision's list stays; [] clears it.
  assumes: AssumesSchema.optional(),
  // What the document is, for routing his feedback (OUTPUT_KINDS). Checked in publish so an unknown value gets OUTPUT_KIND_UNKNOWN. Omitted: the replaced revision's kind stays.
  outputKind: z.string().max(40).optional(),
  assets: z.array(Asset).max(60).optional(),
  expectedRevision: digest.optional(),
}).strict();
export const DocumentSectionSchema = z.object({
  action: z.literal('section'), id: artifactId, sectionId: z.string().min(1).max(64), blocks: z.array(z.unknown()).min(1).max(200),
  assets: z.array(Asset).max(60).optional(), expectedRevision: digest,
}).strict();
export const DocumentGetSchema = z.object({ action: z.literal('get'), id: artifactId }).strict();
export const DocumentPatchBlockSchema = z.object({
  action: z.literal('patch_block'),
  id: artifactId,
  domId: z.string().trim().min(1).max(160).optional(),
  blockId: z.string().trim().min(1).max(160).optional(),
  selector: z.string().trim().min(1).max(240).optional(),
  heading: z.string().trim().min(1).max(200).optional(),
  mode: z.enum(['replace', 'replace_element', 'replace_figure', 'insert_after', 'insert_before', 'remove']).default('replace'),
  block: z.unknown().optional(),
  blocks: z.array(z.unknown()).min(1).max(40).optional(),
  markdown: z.string().max(100_000).optional(),
  patchHtml: z.string().max(250_000).optional(),
  newHtml: z.string().max(250_000).optional(),
  summary: z.string().trim().max(280).optional(),
  assets: z.array(Asset).max(60).optional(),
  expectedRevision: digest.optional(),
}).strict();
export const DocumentToolSchema = z.discriminatedUnion('action', [DocumentPublishSchema, DocumentSectionSchema, DocumentGetSchema, DocumentPatchBlockSchema]);
export const OwnerSectionSchema = z.object({ markdown: z.string().max(200_000), expectedRevision: digest }).strict();
/** #608: his text, as the whole list of blocks he sees, from the revision he started from. */
export const OwnerTextSchema = z.object({ blocks: z.array(z.unknown()).min(1).max(4000), expectedRevision: digest,
  /** #615: the draft this editor continues (null: none yet). Another tab's draft makes the save stale. */
  draftVersion: z.string().min(1).max(64).nullable().optional() }).strict();
export const OwnerWordsSchema = z.object({ wordsId: z.string().min(1).max(64), action: z.enum(['restore', 'dismiss']) }).strict();

/** #608: his saved text not yet a revision. It becomes one after this pause, or before an agent reads or writes. */
export interface OwnerDraft { base: string; blocks: DocumentBlock[]; savedAt: string;
  /** #615: changes on every save; the next save must name it, so a second tab never writes over the first. */
  version?: string }

const slugOf = (title: string) => title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'document';
const issues = (error: z.ZodError) => error.issues.slice(0, 6).map(issue => `${issue.path.join('.') || 'document'}: ${issue.message}`).join('; ');
const now = () => new Date().toISOString();

export class NativeDocumentTool {
  constructor(readonly store: ArtifactStore) {
    store.db.exec('CREATE TABLE IF NOT EXISTS board_documents(artifact_id TEXT PRIMARY KEY,at TEXT NOT NULL)');
    store.db.exec('CREATE TABLE IF NOT EXISTS native_document_sections(artifact_id TEXT NOT NULL,section_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(artifact_id,section_id))');
    // #608: his text being written (one row per document), the revisions it became, and the words he wrote.
    // #608 review: any other writer (the register CLI included) commits his draft before its revision lands.
    store.beforeRegister = id => { this.flushOwner(id, true); };
    store.db.exec(`CREATE TABLE IF NOT EXISTS native_document_owner_drafts(artifact_id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_document_owner_commits(artifact_id TEXT NOT NULL,revision TEXT NOT NULL,base TEXT NOT NULL,PRIMARY KEY(artifact_id,revision));
      CREATE TABLE IF NOT EXISTS native_document_owner_words(id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL,payload TEXT NOT NULL)`);
    // #615: the draft version a revision of his came from (added after #608).
    try { store.db.exec('ALTER TABLE native_document_owner_commits ADD COLUMN version TEXT'); } catch { /* Already there. */ }
  }

  /** #608: a pause longer than this ends his editing session: his text becomes one revision. */
  ownerPauseMs = 30_000;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Last change per section, for the reader. Empty for a document no tool wrote. */
  sectionEdits(id: string): Record<string, SectionEdit> {
    const rows = this.store.db.prepare('SELECT section_id,payload FROM native_document_sections WHERE artifact_id=?').all(id) as { section_id: string; payload: string }[];
    return Object.fromEntries(rows.map(row => [row.section_id, JSON.parse(row.payload) as SectionEdit]));
  }

  /** #409: called before a new revision replaces `revision` as the current one (set by the service). */
  beforeRevision?: (id: string, revision: string) => void;
  /** #409: the tree read a revision's heading teaches are checked and resolved with, when the caller gives none (set by the service). */
  teachesTree?: () => TeachesContext;

  handle(raw: unknown, source: DocumentSource, tree?: TeachesContext) {
    const input = DocumentToolSchema.safeParse(raw);
    if (!input.success) throw new NativeDocumentError('DOCUMENT_INPUT', `Invalid board_document input. ${issues(input.error)}`);
    // #608: an agent always reads and writes over his latest words, never under a draft (a publish without id names it by its title).
    this.flushOwner(input.data.action === 'publish' ? input.data.id ?? slugOf(input.data.title) : input.data.id, true);
    if (input.data.action === 'get') return this.get(input.data.id);
    if (input.data.action === 'section') return this.section(input.data, source, tree);
    if (input.data.action === 'patch_block') return this.patchBlock(input.data, source, tree);
    return this.publish(input.data, source, tree);
  }

  get(id: string) {
    const current = this.current(id);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    const edits = this.sectionEdits(id);
    return {
      id, title: current.title, revision: current.revision, url: this.url(id), document: current.document,
      sections: current.document.blocks.flatMap(block => block.type === 'heading' ? [{ id: block.id, level: block.level, text: block.text, edited: edits[block.id] ?? null }] : []),
    };
  }

  publish(input: z.infer<typeof DocumentPublishSchema>, source: DocumentSource, tree?: TeachesContext) {
    const id = input.id ?? slugOf(input.title);
    if (!artifactId.safeParse(id).success) throw new NativeDocumentError('DOCUMENT_ID', 'Give an id: letters, digits, dot, dash or underscore.');
    const previous = this.exists(id) ? this.current(id) : null;
    if (previous && !input.expectedRevision)
      throw new NativeDocumentError('DOCUMENT_EXISTS', `DOCUMENT_EXISTS: a document ${id} exists at revision ${previous.revision}. Read it with action get, then publish with that expectedRevision, or choose another id.`, 409, { id, revision: previous.revision });
    if (!previous && input.expectedRevision) throw new NativeDocumentError('DOCUMENT_NOT_FOUND', `No document ${id} to replace.`, 404);
    if (previous && previous.revision !== input.expectedRevision) throw this.stale(id, previous.revision);
    if (previous && !previous.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    // #497 phase 3: the list of the call, else the one inside `document` (what `get` returns), else the replaced revision's.
    const inside = typeof input.document === 'object' && input.document !== null ? (input.document as { assumes?: unknown }).assumes : undefined;
    const insideList = inside === undefined ? undefined : AssumesSchema.safeParse(inside);
    if (insideList && !insideList.success) throw new NativeDocumentError('DOCUMENT_SCHEMA', `The document does not match master-board.document/1. ${issues(insideList.error)}`);
    const asked = input.assumes ?? insideList?.data;
    const insideKind = typeof input.document === 'object' && input.document !== null ? (input.document as { outputKind?: unknown }).outputKind : undefined;
    const declared = input.outputKind ?? insideKind;
    if (declared !== undefined && !isOutputKind(declared)) throw new NativeDocumentError('OUTPUT_KIND_UNKNOWN', OUTPUT_KIND_UNKNOWN);
    const document = this.teaches(this.parse(this.withOutputKind(this.withAssumes(input.document, asked, previous?.document ?? null), declared, previous?.document ?? null)), previous?.document ?? null, tree);
    // A new list names tree topics (a list kept from the previous revision stays as it was).
    if (asked?.length) {
      const read = tree ?? this.teachesTree?.() ?? null;
      const refusal = read ? assumesProblem(asked, read) : { code: 'ASSUMES_UNCHECKED', error: 'ASSUMES_UNCHECKED: this store cannot check assumes against the Library. Fix: publish through the Board (board_document).' };
      if (refusal) throw new NativeDocumentError(refusal.code, refusal.error);
    }
    const assets = this.assets(input.assets ?? [], document);
    const manifest = tags(() => prepareRegistration(this.store, {
      schema: 'master-board.artifact/1', id, title: input.title, kind: 'explanation', context: input.purpose === 'explain' ? 'work' : 'study',
      origin: { kind: input.origin }, project: input.project ?? previous?.manifest.project ?? 'none', purpose: input.purpose, summary: input.summary ?? previous?.summary ?? '',
      document: 'document.json', creator: null, links: previous?.manifest.links ?? [], conceptIds: previous?.manifest.conceptIds ?? [], questions: [],
    }, envOf(source)));
    const files = new Map(assets);
    const result = this.register(id, manifest, document, files, input.expectedRevision);
    this.store.db.prepare('INSERT OR IGNORE INTO board_documents VALUES(?,?)').run(id, now());
    this.record(id, previous?.document ?? null, document, source, false);
    if (result.changed) this.agentWrote(id, document, source);
    return this.receipt(id, result.changed);
  }

  section(input: z.infer<typeof DocumentSectionSchema>, source: DocumentSource, tree?: TeachesContext) {
    const current = this.current(input.id);
    if (current.revision !== input.expectedRevision) throw this.stale(input.id, current.revision);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${input.id} is not a native document.`, 400);
    const blocks = current.document.blocks;
    const range = sectionRange(blocks, input.sectionId);
    if (!range) throw new NativeDocumentError('DOCUMENT_SECTION_NOT_FOUND', `No heading has the id ${input.sectionId}. Sections: ${blocks.filter(b => b.type === 'heading').map(b => b.id).join(', ')}.`, 404);
    const first = input.blocks[0] as { type?: unknown; id?: unknown } | undefined;
    const replacement = first?.type === 'heading' ? input.blocks : [blocks[range.start], ...input.blocks];
    if ((replacement[0] as { id?: unknown }).id !== input.sectionId) throw new NativeDocumentError('DOCUMENT_SECTION_HEADING', `The section must keep its heading id ${input.sectionId}.`);
    const questions = new Set(current.manifest.questions.map(q => q.id));
    const document = this.teaches(this.parse({ ...current.document, blocks: [...blocks.slice(0, range.start), ...replacement, ...blocks.slice(range.end)] }, questions), current.document, tree);
    if ((document.blocks[range.start] as { level?: number }).level !== range.level) throw new NativeDocumentError('DOCUMENT_SECTION_HEADING', 'The section keeps its heading level.');
    const files = this.carried(input.id, current.revision, current.files);
    for (const [path, bytes] of this.assets(input.assets ?? [], document, new Set(files.keys()), questions)) files.set(path, bytes);
    const result = this.register(input.id, current.manifest as unknown as Record<string, unknown>, document, files, input.expectedRevision);
    if (result.changed) { this.write(input.id, input.sectionId, { by: byOf(source), owner: false, at: now() }); this.agentWrote(input.id, document, source); }
    return this.receipt(input.id, result.changed, input.sectionId);
  }

  /** Surgical single-block patch for a native document (replace, insert_after, insert_before, remove). */
  patchBlock(input: z.infer<typeof DocumentPatchBlockSchema>, source: DocumentSource, tree?: TeachesContext) {
    const current = this.current(input.id);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${input.id} is not a native document.`, 400);
    if (input.expectedRevision && current.revision !== input.expectedRevision) {
      throw this.stale(input.id, current.revision);
    }
    const blocks = current.document.blocks;
    const rawTarget = (input.blockId ?? input.domId ?? '').trim() || (input.selector?.startsWith('#') ? input.selector.slice(1).trim() : '');
    let idx = rawTarget ? blocks.findIndex(b => b.id === rawTarget) : -1;
    let matchedBy: 'domId' | 'heading' = 'domId';
    if (idx === -1 && input.heading) {
      const needle = input.heading.trim().toLowerCase();
      idx = blocks.findIndex(b => b.type === 'heading' && (b.id === input.heading!.trim() || b.text.trim().toLowerCase() === needle));
      matchedBy = 'heading';
    }
    if (idx === -1) {
      throw new NativeDocumentError('DOCUMENT_BLOCK_NOT_FOUND', `No block matched ${rawTarget || input.heading || '(empty target)'} in ${input.id}.`, 404);
    }

    const target = blocks[idx]!;
    let nextBlocks: unknown[];
    if (input.mode === 'remove') {
      nextBlocks = [...blocks.slice(0, idx), ...blocks.slice(idx + 1)];
      if (nextBlocks.length === 0) throw new NativeDocumentError('DOCUMENT_EMPTY', 'A document must keep at least one block.', 400);
    } else {
      let incoming: unknown[];
      if (input.blocks && input.blocks.length > 0) {
        incoming = input.blocks;
      } else if (input.block !== undefined) {
        incoming = [input.block];
      } else if (input.markdown !== undefined) {
        const blockId = input.mode === 'replace' || input.mode === 'replace_element' || input.mode === 'replace_figure'
          ? target.id
          : uniqueId(blocks, `${target.id}-patch`);
        incoming = [{ type: 'text', id: blockId, markdown: input.markdown }];
      } else {
        throw new NativeDocumentError('DOCUMENT_PATCH_EMPTY', 'Give block, blocks, or markdown for patch_block on a native document.', 400);
      }
      if (input.mode === 'insert_after') {
        nextBlocks = [...blocks.slice(0, idx + 1), ...incoming, ...blocks.slice(idx + 1)];
      } else if (input.mode === 'insert_before') {
        nextBlocks = [...blocks.slice(0, idx), ...incoming, ...blocks.slice(idx)];
      } else {
        nextBlocks = [...blocks.slice(0, idx), ...incoming, ...blocks.slice(idx + 1)];
      }
    }

    const questions = new Set(current.manifest.questions.map(q => q.id));
    const document = this.teaches(this.parse({ ...current.document, blocks: nextBlocks }, questions), current.document, tree);
    const files = this.carried(input.id, current.revision, current.files);
    for (const [path, bytes] of this.assets(input.assets ?? [], document, new Set(files.keys()), questions)) files.set(path, bytes);
    const result = this.register(input.id, current.manifest as unknown as Record<string, unknown>, document, files, current.revision);
    let owningHeading: string | undefined;
    for (let i = Math.min(idx, document.blocks.length - 1); i >= 0; i--) {
      if (document.blocks[i]?.type === 'heading') { owningHeading = document.blocks[i]!.id; break; }
    }
    if (result.changed) {
      if (owningHeading) this.write(input.id, owningHeading, { by: byOf(source), owner: false, at: now() });
      this.agentWrote(input.id, document, source);
    }
    return {
      ...this.receipt(input.id, result.changed, owningHeading),
      kind: 'document' as const,
      matchedBy,
      blockId: target.id,
      summary: input.summary ?? 'Block patched',
    };
  }

  /**
   * Atomic coupled re-edition (`Recompose au propre`): updates multiple typed blocks
   * (markdown and/or caption) in one single revision, guarded strictly by `expectedRevision`.
   */
  recomposeBlocks(
    id: string,
    input: {
      expectedRevision: string;
      patches: Array<{ blockId: string; field: 'markdown' | 'caption'; afterText: string }>;
      summary?: string;
    },
    source: DocumentSource,
    tree?: TeachesContext,
  ) {
    this.flushOwner(id, true);
    const current = this.current(id);
    if (!current.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    if (current.revision !== input.expectedRevision) {
      throw this.stale(id, current.revision);
    }
    if (!input.patches.length) {
      throw new NativeDocumentError('DOCUMENT_RECOMPOSE_EMPTY', 'Give at least one block patch to recompose.', 400);
    }
    const patchMap = new Map(input.patches.map((p) => [`${p.blockId}:${p.field}`, p]));
    const matchedKeys = new Set<string>();
    const changedBlockIds: string[] = [];
    const nextBlocks = current.document.blocks.map((block) => {
      const mdKey = `${block.id}:markdown`;
      const capKey = `${block.id}:caption`;
      const mdPatch = patchMap.get(mdKey);
      const capPatch = patchMap.get(capKey);
      if (mdPatch && (block.type === 'text' || block.type === 'aside')) {
        matchedKeys.add(mdKey);
        changedBlockIds.push(block.id);
        return { ...block, markdown: mdPatch.afterText };
      }
      if (capPatch && (block.type === 'image' || block.type === 'interactive' || block.type === 'video')) {
        matchedKeys.add(capKey);
        changedBlockIds.push(block.id);
        return { ...block, caption: capPatch.afterText };
      }
      return block;
    });
    const missingKeys = [...patchMap.keys()].filter((k) => !matchedKeys.has(k));
    if (missingKeys.length > 0) {
      throw new NativeDocumentError(
        'DOCUMENT_BLOCK_NOT_FOUND',
        `Requested recompose target(s) not found or incompatible: ${missingKeys.join(', ')}.`,
        404,
      );
    }
    const questions = new Set(current.manifest.questions.map((q) => q.id));
    const document = this.teaches(
      this.parse({ ...current.document, blocks: nextBlocks }, questions),
      current.document,
      tree,
    );
    const files = this.carried(id, current.revision, current.files);
    const result = this.register(
      id,
      current.manifest as unknown as Record<string, unknown>,
      document,
      files,
      input.expectedRevision,
    );
    if (result.changed) {
      this.record(id, current.document, document, source, false);
      this.agentWrote(id, document, source);
    }
    return {
      ...this.receipt(id, result.changed),
      previousRevision: current.revision,
      changedBlockIds,
    };
  }

  /**
   * 1-click rollback (`Annuler -> v1`): restores the exact typed document blocks of
   * `targetRevision` as a clean new revision while preserving all probes and history.
   */
  revertRevision(
    id: string,
    input: { expectedRevision: string; targetRevision: string },
    source: DocumentSource,
    tree?: TeachesContext,
  ) {
    this.flushOwner(id, true);
    const current = this.current(id);
    if (!current.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    if (current.revision !== input.expectedRevision) {
      throw this.stale(id, current.revision);
    }
    const targetDoc = this.documentAt(id, input.targetRevision);
    if (!targetDoc) {
      throw new NativeDocumentError('DOCUMENT_REVISION_NOT_FOUND', `Revision ${input.targetRevision} was not found for ${id}.`, 404);
    }
    const questions = new Set(current.manifest.questions.map((q) => q.id));
    const document = this.teaches(this.parse(targetDoc, questions), current.document, tree);
    const files = this.carried(id, current.revision, current.files);
    const result = this.register(
      id,
      current.manifest as unknown as Record<string, unknown>,
      document,
      files,
      input.expectedRevision,
    );
    if (result.changed) {
      this.record(id, current.document, document, source, false);
      this.agentWrote(id, document, source);
    }
    return {
      ...this.receipt(id, result.changed),
      previousRevision: current.revision,
      restoredFromRevision: input.targetRevision,
    };
  }

  /**
   * Insert a native `ImageBlock` (uploaded file or AI-generated image/diagram) right after `afterBlockId`
   * (or at the end of the document) without polluting surrounding text blocks with raw Markdown image syntax.
   */
  insertImageBlock(
    id: string,
    input: {
      expectedRevision?: string | null;
      afterBlockId?: string | null;
      filename: string;
      bytes: Buffer;
      alt: string;
      caption?: string | null;
      width?: number | null;
      height?: number | null;
    },
    source: DocumentSource,
    tree?: TeachesContext,
  ) {
    // Check expectedRevision against the pre-flush revision so flushing the owner's own in-flight draft
    // (e.g. typing `/image` right after editing a paragraph) never falsely rejects with 409 stale conflict.
    const preFlush = this.current(id);
    if (!preFlush.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    if (input.expectedRevision && preFlush.revision !== input.expectedRevision) {
      throw this.stale(id, preFlush.revision);
    }
    this.flushOwner(id, true);
    const current = this.current(id);
    if (!current.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    const ext = extname(input.filename).toLowerCase();
    const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'];
    if (!IMAGE_EXTS.includes(ext)) {
      throw new NativeDocumentError('DOCUMENT_ASSET', `Unsupported image extension: ${ext || '(none)'}.`, 400);
    }
    if (input.bytes.length === 0 || input.bytes.length > MAX_BYTES) {
      throw new NativeDocumentError('DOCUMENT_TOO_LARGE', 'Image must be between 1 byte and 8 MB.', 400);
    }
    const stem = input.filename
      .slice(0, input.filename.length - ext.length)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'image';
    const uniqueSuffix = randomUUID().slice(0, 8);
    const assetPath = `assets/${stem}-${uniqueSuffix}${ext}`;
    const blockId = freshBlockId(current.document.blocks);
    const width = Math.max(64, Math.min(4096, Math.round(Number(input.width) || 1200)));
    const height = Math.max(64, Math.min(4096, Math.round(Number(input.height) || 680)));
    const newBlock: DocumentBlock = {
      type: 'image',
      id: blockId,
      src: assetPath,
      alt: (input.alt || 'Image').trim().slice(0, 280),
      width,
      height,
      ...(input.caption?.trim() ? { caption: input.caption.trim().slice(0, 400) } : {}),
    };
    const nextBlocks = [...current.document.blocks];
    const insertAfter = input.afterBlockId
      ? nextBlocks.findIndex((b) => b.id === input.afterBlockId)
      : -1;
    if (insertAfter >= 0) nextBlocks.splice(insertAfter + 1, 0, newBlock);
    else nextBlocks.push(newBlock);

    const questions = new Set(current.manifest.questions.map((q) => q.id));
    const document = this.teaches(
      this.parse({ ...current.document, blocks: nextBlocks }, questions),
      current.document,
      tree,
    );
    const carriedFiles = this.carried(id, current.revision, current.files);
    const validatedNew = this.assets(
      [{ path: assetPath, base64: input.bytes.toString('base64') }],
      document,
      new Set(carriedFiles.keys()),
      questions,
    );
    for (const [p, b] of validatedNew) carriedFiles.set(p, b);
    const result = this.register(
      id,
      current.manifest as unknown as Record<string, unknown>,
      document,
      carriedFiles,
      current.revision,
    );
    if (result.changed) {
      this.record(id, current.document, document, source, true);
    }
    return {
      ...this.receipt(id, result.changed),
      previousRevision: current.revision,
      blockId,
      src: assetPath,
      width,
      height,
    };
  }

  /**
   * Insert a native `InteractiveBlock` (live interactive chart, visualization, or explorable widget)
   * right after `afterBlockId` (or at the end of the document) as a clean self-contained HTML asset.
   */
  insertInteractiveBlock(
    id: string,
    input: {
      expectedRevision?: string | null;
      afterBlockId?: string | null;
      title: string;
      html: string;
      caption?: string | null;
      fallbackText?: string | null;
      minHeight?: number | null;
      maxHeight?: number | null;
      wide?: boolean;
    },
    source: DocumentSource,
    tree?: TeachesContext,
  ) {
    const preFlush = this.current(id);
    if (!preFlush.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    if (input.expectedRevision && preFlush.revision !== input.expectedRevision) {
      throw this.stale(id, preFlush.revision);
    }
    this.flushOwner(id, true);
    const current = this.current(id);
    if (!current.document) {
      throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    }
    const cleanHtml = input.html.trim();
    if (!cleanHtml) {
      throw new NativeDocumentError('DOCUMENT_ASSET', 'Interactive visualization HTML cannot be empty.', 400);
    }
    const bytes = Buffer.from(cleanHtml, 'utf8');
    if (bytes.length > 512 * 1024) {
      throw new NativeDocumentError('DOCUMENT_TOO_LARGE', 'Interactive visualization HTML exceeds 512 KB.', 400);
    }
    const title = input.title.trim().slice(0, 280) || 'Visualisation interactive';
    const stem = slugOf(title).slice(0, 36) || 'viz';
    const uniqueSuffix = randomUUID().slice(0, 8);
    const entry = `assets/clicky-viz-${stem}-${uniqueSuffix}.html`;
    const blockId = freshBlockId(current.document.blocks);
    const minHeight = Math.max(160, Math.min(1200, Math.round(Number(input.minHeight) || 320)));
    const maxHeight = Math.max(minHeight, Math.min(2400, Math.round(Number(input.maxHeight) || Math.max(minHeight + 240, 620))));
    const fallbackText = (input.fallbackText?.trim() || input.caption?.trim() || title).slice(0, 2000);
    const newBlock: DocumentBlock = {
      type: 'interactive',
      id: blockId,
      entry,
      title,
      minHeight,
      maxHeight,
      ...(input.caption?.trim() ? { caption: input.caption.trim().slice(0, 800) } : {}),
      ...(input.wide ? { wide: true } : {}),
      fallback: { text: fallbackText },
    };
    const nextBlocks = [...current.document.blocks];
    const insertAfter = input.afterBlockId
      ? nextBlocks.findIndex((b) => b.id === input.afterBlockId)
      : -1;
    if (insertAfter >= 0) nextBlocks.splice(insertAfter + 1, 0, newBlock);
    else nextBlocks.push(newBlock);

    const questions = new Set(current.manifest.questions.map((q) => q.id));
    const document = this.teaches(
      this.parse({ ...current.document, blocks: nextBlocks }, questions),
      current.document,
      tree,
    );
    const carriedFiles = this.carried(id, current.revision, current.files);
    const validatedNew = this.assets(
      [{ path: entry, text: cleanHtml }],
      document,
      new Set(carriedFiles.keys()),
      questions,
    );
    for (const [p, b] of validatedNew) carriedFiles.set(p, b);
    const result = this.register(
      id,
      current.manifest as unknown as Record<string, unknown>,
      document,
      carriedFiles,
      current.revision,
    );
    if (result.changed) {
      this.record(id, current.document, document, source, false);
      this.agentWrote(id, document, source);
    }
    return {
      ...this.receipt(id, result.changed),
      previousRevision: current.revision,
      blockId,
      entry,
    };
  }

  /** #566: he keeps (or stops keeping) an agent's section: its text and author stay, `validatedBy` is set or removed. */
  validateSection(id: string, sectionId: string, keep: boolean) {
    const edit = this.sectionEdits(id)[sectionId];
    if (!edit) throw new NativeDocumentError('DOCUMENT_SECTION_NOT_FOUND', 'This section has no record.', 404);
    const { validatedBy: _old, ...rest } = edit;
    this.write(id, sectionId, keep ? { ...rest, validatedBy: 'owner' } : rest);
    return { sectionEdits: this.sectionEdits(id) };
  }

  /** The owner edits a text section's own text on the Board. A stale revision is refused with the current text. */
  ownerSection(id: string, sectionId: string, raw: unknown) {
    const input = OwnerSectionSchema.parse(raw);
    this.flushOwner(id, true);
    const current = this.current(id);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    const blocks = current.document.blocks;
    const run = ownRun(blocks, sectionId);
    if (!run) throw new NativeDocumentError('DOCUMENT_SECTION_NOT_FOUND', 'This section is not in the document any more.', 404);
    if (current.revision !== input.expectedRevision) throw this.stale(id, current.revision, { theirs: sectionText(blocks, sectionId) });
    if (!isTextSection(blocks, sectionId)) throw new NativeDocumentError('DOCUMENT_SECTION_NOT_TEXT', 'Only a section of plain text can be edited here.');
    const text = input.markdown.trim();
    const own = blocks.slice(run.start, run.end);
    const keep = own[0]?.id ?? uniqueId(blocks, `${sectionId}-text`);
    const next: DocumentBlock[] = [...blocks.slice(0, run.start), ...(text ? [{ type: 'text', id: keep, markdown: text } as DocumentBlock] : []), ...blocks.slice(run.end)];
    const document = this.teaches(this.parse({ ...current.document, blocks: next }, new Set(current.manifest.questions.map(q => q.id))), current.document);
    const result = this.register(id, current.manifest as unknown as Record<string, unknown>, document, this.carried(id, current.revision, current.files), input.expectedRevision);
    if (result.changed) this.write(id, sectionId, { by: null, owner: true, at: now() });
    return { ...this.receipt(id, result.changed, sectionId), sectionEdits: this.sectionEdits(id) };
  }

  /* ───────────── #608: he writes in the document ───────────── */

  /**
   * His text, saved about 2 s after he stops typing. It is kept as a draft over the revision he started from, and
   * becomes one revision by him after a pause of `ownerPauseMs`, or at once before an agent reads or writes the
   * document. A save after that revision continues from it. Any other revision in between is refused (DOCUMENT_STALE).
   */
  ownerText(id: string, raw: unknown) {
    const input = OwnerTextSchema.parse(raw);
    const current = this.current(id);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    // #615: his text continues one thing: the current revision with the draft this editor wrote (or none), or the
    // revision his own draft became after a pause. Another tab's draft, or any other revision, makes it stale.
    const draft = this.ownerDraft(id), from = input.draftVersion ?? null;
    const commit = this.commitOf(id, current.revision);
    const continues = current.revision === input.expectedRevision
      ? !draft || draft.base !== current.revision || (draft.version ?? null) === from
      : commit !== null && commit.base === input.expectedRevision && commit.version === from && !draft;
    if (!continues) throw this.stale(id, current.revision, { draft: Boolean(draft) });
    const base = current.revision;
    const version = randomUUID();
    const blocks = this.ownerBlocks(current.document.blocks, input.blocks);
    // Checked now, so an error shows while he types, not 30 s later.
    this.teaches(this.parse({ ...current.document, blocks }, new Set(current.manifest.questions.map(q => q.id))), current.document);
    const same = JSON.stringify(blocks) === JSON.stringify(current.document.blocks);
    if (same) this.store.db.prepare('DELETE FROM native_document_owner_drafts WHERE artifact_id=?').run(id);
    else this.store.db.prepare('INSERT INTO native_document_owner_drafts VALUES(?,?) ON CONFLICT(artifact_id) DO UPDATE SET payload=excluded.payload')
      .run(id, JSON.stringify({ base, blocks, savedAt: now(), version } satisfies OwnerDraft));
    this.schedule(id);
    return { id, base, revision: current.revision, saved: true, pending: !same, draftVersion: same ? null : version };
  }

  /** His draft, when it continues the current revision. */
  ownerDraft(id: string): OwnerDraft | null {
    const row = this.store.db.prepare('SELECT payload FROM native_document_owner_drafts WHERE artifact_id=?').get(id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) as OwnerDraft : null;
  }

  /**
   * His draft becomes a revision by him: after the pause, or at once (`force`). A draft over a revision another writer
   * replaced is never dropped silently: the words it added are kept as his removed words, so « Restore » shows them.
   */
  flushOwner(id: string | undefined, force = false): string | null {
    if (!id) return null;
    const draft = this.ownerDraft(id);
    if (!draft) return null;
    if (!force && Date.now() - Date.parse(draft.savedAt) < this.ownerPauseMs) return null;
    let current;
    try { current = this.current(id); } catch { return null; }
    this.store.db.prepare('DELETE FROM native_document_owner_drafts WHERE artifact_id=?').run(id);
    if (!current.document) return null;
    if (current.revision === draft.base) return this.commitOwner(id, current, draft.blocks, draft.version ?? null);
    const base = this.documentAt(id, draft.base);
    const known = new Set(this.words(id).map(words => fold(words.text)));
    const at = now();
    for (const passage of newPassages(base?.blocks ?? [], draft.blocks)) {
      if (known.has(fold(passage.text)) || holds(current.document.blocks, passage.text)) continue;
      this.putWords(id, { id: randomUUID(), ...passage, at, removed: { revision: current.revision, by: null, at } });
    }
    return null;
  }

  /**
   * The words of his that a later revision no longer holds, for « What changed since you read ». Words he removed
   * himself are no longer recorded, so a recorded passage missing from the document was removed by another writer,
   * whatever its path (board_document, the register CLI).
   */
  removedWords(id: string): OwnerWords[] {
    let current: NativeDocument | null = null;
    try { current = this.current(id).document; } catch { /* No document: nothing to compare. */ }
    const revision = (() => { try { return this.store.revision(id).revision; } catch { return ''; } })();
    return this.words(id).flatMap(words => {
      if (words.removed) return [words];
      if (current && !holds(current.blocks, words.text)) return [{ ...words, removed: { revision, by: null, at: words.at } }];
      return [];
    }).sort((a, b) => a.at.localeCompare(b.at));
  }

  /** « Restore » puts his removed words back as a new revision by him; « dismiss » forgets them. */
  ownerWords(id: string, raw: unknown) {
    const input = OwnerWordsSchema.parse(raw);
    this.flushOwner(id, true);
    const words = this.words(id).find(item => item.id === input.wordsId);
    if (!words) throw new NativeDocumentError('DOCUMENT_WORDS_NOT_FOUND', 'These words are not recorded.', 404);
    if (input.action === 'dismiss') {
      this.store.db.prepare('DELETE FROM native_document_owner_words WHERE id=?').run(words.id);
      return { id, revision: this.store.revision(id).revision, removedWords: this.removedWords(id) };
    }
    const current = this.current(id);
    if (!current.document) throw new NativeDocumentError('DOCUMENT_NOT_NATIVE', `${id} is not a native document.`, 400);
    const blocks = restorePassage(current.document.blocks, words, freshBlockId(current.document.blocks));
    const revision = this.commitOwner(id, current, blocks);
    return { id, revision, removedWords: this.removedWords(id) };
  }

  /** One revision by him, his section marks and the words he wrote. */
  private commitOwner(id: string, current: ReturnType<NativeDocumentTool['current']>, blocks: DocumentBlock[], version: string | null = null): string {
    const before = current.document!;
    const document = this.teaches(this.parse({ ...before, blocks }, new Set(current.manifest.questions.map(q => q.id))), before);
    const result = this.register(id, current.manifest as unknown as Record<string, unknown>, document, this.carried(id, current.revision, current.files), current.revision);
    if (!result.changed) return current.revision;
    const revision = this.store.revision(id).revision;
    this.record(id, before, document, { provider: 'cli', sessionId: null }, true);
    this.store.db.prepare('INSERT OR REPLACE INTO native_document_owner_commits(artifact_id,revision,base,version) VALUES(?,?,?,?)').run(id, revision, current.revision, version);
    // His words: those he removed himself are forgotten; those he wrote now are kept; those he restored are back.
    const at = now();
    for (const words of this.words(id)) {
      const there = holds(document.blocks, words.text);
      if (!there && !words.removed && holds(before.blocks, words.text)) this.store.db.prepare('DELETE FROM native_document_owner_words WHERE id=?').run(words.id);
      else if (there && words.removed) this.putWords(id, { ...words, removed: undefined });
    }
    const known = new Set(this.words(id).map(words => fold(words.text)));
    for (const passage of newPassages(before.blocks, document.blocks)) {
      if (known.has(fold(passage.text))) continue;
      this.putWords(id, { id: randomUUID(), ...passage, at });
    }
    return revision;
  }

  /** An agent's revision: his words it no longer holds are marked removed by it; words it holds again are back. */
  private agentWrote(id: string, document: NativeDocument, source: DocumentSource) {
    const revision = this.store.revision(id).revision, at = now();
    for (const words of this.words(id)) {
      const there = holds(document.blocks, words.text);
      if (!there && !words.removed) this.putWords(id, { ...words, removed: { revision, by: byOf(source), at } });
      else if (there && words.removed) this.putWords(id, { ...words, removed: undefined });
    }
  }

  /**
   * His list of blocks, checked against the current one: figures, questions, media, side notes and text behind
   * feedback stay exactly as they are, in the same order; headings keep their id, level and what they teach; only
   * text and heading words change. Text blocks may be added or removed.
   */
  private ownerBlocks(current: readonly DocumentBlock[], raw: unknown[]): DocumentBlock[] {
    const bad = (message: string) => new NativeDocumentError('DOCUMENT_OWNER_BLOCKS', message);
    const headings = new Map(current.flatMap(block => block.type === 'heading' ? [[block.id, block] as const] : []));
    const texts = new Map(current.flatMap(block => block.type === 'text' ? [[block.id, block] as const] : []));
    const islands = current.filter(isIsland).map(canonical);
    const out: DocumentBlock[] = [];
    const seen: string[] = [];
    for (const item of raw) {
      const block = item as { type?: unknown; id?: unknown; text?: unknown; markdown?: unknown };
      if (!block || typeof block !== 'object' || typeof block.id !== 'string') throw bad('Each block needs an id.');
      if (block.type === 'heading') {
        const old = headings.get(block.id);
        if (!old) throw bad(`No heading ${block.id} in the document.`);
        if (typeof block.text !== 'string' || !block.text.trim()) continue;
        out.push({ ...old, text: block.text.trim() });
        continue;
      }
      const old = texts.get(block.id);
      if (block.type === 'text' && (!old || !isIsland(old))) {
        if (typeof block.markdown !== 'string') throw bad(`Text block ${block.id} needs markdown.`);
        if (!block.markdown.trim()) continue;
        out.push(old ? { ...old, markdown: block.markdown } : { type: 'text', id: block.id, markdown: block.markdown } as DocumentBlock);
        continue;
      }
      seen.push(canonical(item));
      out.push(item as DocumentBlock);
    }
    if (seen.length !== islands.length || seen.some((island, index) => island !== islands[index]))
      throw bad('Figures, questions and media stay as they are; only text changes here.');
    return out;
  }

  /** The revision of his this one is, with the draft version it came from. */
  commitOf(id: string, revision: string): { base: string; version: string | null } | null {
    const row = this.store.db.prepare('SELECT base,version FROM native_document_owner_commits WHERE artifact_id=? AND revision=?').get(id, revision) as { base: string; version: string | null } | undefined;
    return row ? { base: row.base, version: row.version ?? null } : null;
  }

  private words(id: string): OwnerWords[] {
    return (this.store.db.prepare('SELECT payload FROM native_document_owner_words WHERE artifact_id=?').all(id) as { payload: string }[]).map(row => JSON.parse(row.payload) as OwnerWords);
  }

  private putWords(id: string, words: OwnerWords) {
    const { removed, ...rest } = words;
    this.store.db.prepare('INSERT INTO native_document_owner_words VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(words.id, id, JSON.stringify(removed ? { ...rest, removed } : rest));
  }

  private schedule(id: string) {
    clearTimeout(this.timers.get(id));
    const timer = setTimeout(() => { this.timers.delete(id); try { this.flushOwner(id); } catch { /* The next read or write commits it. */ } }, this.ownerPauseMs + 500);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  /* ───────────── Internals ───────────── */

  private exists(id: string) { return this.store.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id) !== undefined; }

  /** #409: the document at one revision, or null (a view event names the revision he saw). */
  documentAt(id: string, revision: string): NativeDocument | null {
    try {
      const row = this.store.revision(id, revision);
      return row.manifest.document ? NativeDocumentSchema.parse(JSON.parse(this.store.content(id, row.revision, row.manifest.document).bytes.toString('utf8'))) as NativeDocument : null;
    } catch { return null; }
  }

  private current(id: string) {
    let row;
    try { row = this.store.revision(id); } catch (error) {
      if (error instanceof ArtifactError && error.code === 'ARTIFACT_NOT_FOUND') throw new NativeDocumentError('DOCUMENT_NOT_FOUND', `No document ${id}.`, 404);
      throw error;
    }
    const document = row.manifest.document ? NativeDocumentSchema.parse(JSON.parse(this.store.content(id, row.revision, row.manifest.document).bytes.toString('utf8'))) as NativeDocument : null;
    return { revision: row.revision, manifest: row.manifest, files: row.files, title: row.manifest.title, summary: row.manifest.summary, document };
  }

  private stale(id: string, revision: string, extra: Record<string, unknown> = {}) {
    return new NativeDocumentError('DOCUMENT_STALE', `DOCUMENT_STALE: ${id} changed since you read it. Read it again with action get, then retry with expectedRevision ${revision}.`, 409, { id, revision, ...extra });
  }

  /**
   * #409: every revision written here is checked (what its headings teach, against the Library tree; ids the previous
   * revision held stay valid) and carries what its heading teaches ids name (carried from the previous revision).
   * Without a tree, a document whose headings teach is refused: nothing can check it.
   */
  private teaches(document: NativeDocument, previous: NativeDocument | null, tree?: TeachesContext): NativeDocument {
    const read = tree ?? this.teachesTree?.() ?? null, places = headingTeaches(document.blocks);
    if (places.length && !read) throw new NativeDocumentError('DOCUMENT_TEACHES_UNCHECKED', 'DOCUMENT_TEACHES_UNCHECKED: this store cannot check what the headings teach. Fix: publish through the Board (board_document).');
    const kept = new Set(headingTeaches(previous?.blocks).flatMap(place => place.ids));
    // A document's TEACHES_TOO_MANY prints no example (Board manager, 18/11): a section edit, an asset or the schema can
    // each make a merged heading fail, and an example that cannot be fully checked is worse than none. The refusal names
    // every heading that teaches, in order, and the cap.
    const refusal = read ? teachesProblem(places, [], read, kept) ?? tooManyProblem(places, false, () => false, 'document') : null;
    if (refusal) throw new NativeDocumentError(refusal.code, refusal.error);
    return stampHeadings(document, previous, read);
  }

  /** The document with its `assumes`: the call's list, else the replaced revision's. */
  private withAssumes(raw: unknown, assumes: { concept: string; degree: 0 | 1 | 2 | 3 | 4 }[] | undefined, previous: NativeDocument | null): unknown {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
    const { assumes: _own, ...rest } = raw as Record<string, unknown>;
    const list = assumes ?? previous?.assumes;
    return list?.length ? { ...rest, assumes: list } : rest;
  }

  /** The document with its `outputKind`: the call's kind, else the replaced revision's. */
  private withOutputKind(raw: unknown, kind: OutputKind | undefined, previous: NativeDocument | null): unknown {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
    const { outputKind: _own, ...rest } = raw as Record<string, unknown>;
    const chosen = kind ?? previous?.outputKind;
    return chosen ? { ...rest, outputKind: chosen } : rest;
  }

  private parse(raw: unknown, questions: ReadonlySet<string> = new Set()): NativeDocument {
    const parsed = NativeDocumentSchema.safeParse(raw);
    if (!parsed.success) throw new NativeDocumentError('DOCUMENT_SCHEMA', `The document does not match master-board.document/1. ${issues(parsed.error)}`);
    if (parsed.data.source) throw new NativeDocumentError('DOCUMENT_SCHEMA', 'source is for converted originals; board_document writes the document itself.');
    if (parsed.data.blocks.some(block => (block.type === 'question' || block.type === 'aid') && !questions.has(block.questionId)))
      throw new NativeDocumentError('DOCUMENT_SCHEMA', 'Question and aid blocks need registered questions; publish those with the register CLI.');
    return parsed.data as NativeDocument;
  }

  /** New assets: decoded, typed, referenced. Script runs only inside an interactive block's own HTML file. */
  private assets(list: z.infer<typeof Asset>[], document: NativeDocument, existing: ReadonlySet<string> = new Set(), questions: ReadonlySet<string> = new Set()): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    const entries = new Set(document.blocks.flatMap(block => block.type === 'interactive' ? [block.entry] : []));
    let total = 0;
    for (const asset of list) {
      if (asset.path === 'document.json') throw new NativeDocumentError('DOCUMENT_ASSET', 'document.json is the document itself.');
      const type = extname(asset.path).toLowerCase();
      if (!ASSET_TYPES.includes(type)) throw new NativeDocumentError('DOCUMENT_ASSET', `${asset.path}: only images, figure HTML, captions and video. Put script inside an interactive block's HTML file.`);
      if (type === '.html' && !entries.has(asset.path)) throw new NativeDocumentError('DOCUMENT_ASSET', `${asset.path}: an HTML file is only an interactive block's entry.`);
      const bytes = asset.text !== undefined ? Buffer.from(asset.text, 'utf8') : Buffer.from(asset.base64!, 'base64');
      total += bytes.length;
      if (total > MAX_BYTES) throw new NativeDocumentError('DOCUMENT_TOO_LARGE', 'Assets: at most 8 MB per call.');
      const text = type === '.html' || type === '.svg' ? bytes.toString('utf8') : '';
      if (type === '.svg' && /<script\b|\son[a-z]+\s*=/i.test(text)) throw new NativeDocumentError('DOCUMENT_ASSET', `${asset.path}: an image has no script. Use an interactive block.`);
      if (type === '.html' && /<(?:script|link|img|iframe)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(text)) throw new NativeDocumentError('DOCUMENT_ASSET', `${asset.path}: a figure loads nothing remote. Inline its script and style.`);
      out.set(asset.path, bytes);
    }
    const files = new Set([...existing, ...out.keys(), 'document.json']);
    try { validateNativeDocument(document, files, questions); }
    catch (error) { throw new NativeDocumentError('DOCUMENT_ASSET', error instanceof Error ? error.message : 'A document asset is missing.'); }
    return out;
  }

  private carried(id: string, revision: string, files: { path: string }[]): Map<string, Buffer> {
    return new Map(files.filter(file => file.path !== 'document.json').map(file => [file.path, this.store.content(id, revision, file.path).bytes]));
  }

  private register(id: string, manifest: Record<string, unknown>, document: NativeDocument, files: Map<string, Buffer>, expected: string | undefined) {
    const before = this.exists(id) ? this.store.revision(id).revision : null;
    // #409: the revision about to stop being current keeps what it meant (server/concept-views.ts, keepRevision).
    if (before) this.beforeRevision?.(id, before);
    const stage = join(this.store.runtime.dataDir, 'artifacts', 'staging', randomUUID());
    mkdirSync(stage, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(join(stage, 'document.json'), JSON.stringify(document, null, 2) + '\n', { mode: 0o600 });
      for (const [path, bytes] of files) { mkdirSync(dirname(join(stage, path)), { recursive: true, mode: 0o700 }); writeFileSync(join(stage, path), bytes, { mode: 0o600 }); }
      try { this.store.register(manifest, stage, expected, undefined, { teachesChecked: true }); }
      catch (error) {
        if (error instanceof ArtifactError && error.code === 'ARTIFACT_REVISION_CONFLICT') throw this.stale(id, this.store.revision(id).revision);
        if (error instanceof ArtifactError && error.code === 'ARTIFACT_PROJECT_UNKNOWN') throw new NativeDocumentError('DOCUMENT_PROJECT', 'project must be a configured project id, or none.');
        throw error;
      }
    } finally { rmSync(stage, { recursive: true, force: true }); }
    return { changed: before !== this.store.revision(id).revision };
  }

  /** A whole publish records each level-2 section whose content changed, or is new; removed sections lose their record. */
  private record(id: string, before: NativeDocument | null, after: NativeDocument, source: DocumentSource, owner: boolean) {
    const old = sectionPrints(before?.blocks ?? []), next = sectionPrints(after.blocks), at = now();
    for (const [section, print] of next) if (old.get(section) !== print) this.write(id, section, { by: byOf(source), owner, at });
    const headings = new Set(after.blocks.flatMap(block => block.type === 'heading' ? [block.id] : []));
    for (const section of Object.keys(this.sectionEdits(id))) if (!headings.has(section)) this.store.db.prepare('DELETE FROM native_document_sections WHERE artifact_id=? AND section_id=?').run(id, section);
  }

  private write(id: string, section: string, edit: SectionEdit) {
    this.store.db.prepare('INSERT INTO native_document_sections VALUES(?,?,?) ON CONFLICT(artifact_id,section_id) DO UPDATE SET payload=excluded.payload').run(id, section, JSON.stringify(edit));
  }

  private url(id: string) { return `http://127.0.0.1:${this.store.runtime.port}/bibliotheque/${encodeURIComponent(id)}`; }

  private receipt(id: string, changed: boolean, section?: string) {
    return { id, revision: this.store.revision(id).revision, changed, url: this.url(id), ...(section ? { section } : {}) };
  }
}

/** The section's own text, as the owner edits it: its text blocks joined by a blank line. */
export function sectionText(blocks: readonly DocumentBlock[], sectionId: string): string {
  const run = ownRun(blocks, sectionId);
  return run ? blocks.slice(run.start, run.end).flatMap(block => block.type === 'text' ? [block.markdown] : []).join('\n\n') : '';
}

const fold = (text: string) => text.replace(/\s+/g, ' ').trim();

/** JSON with sorted keys: the same block, whatever order its fields came in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item));
}

function uniqueId(blocks: readonly DocumentBlock[], wanted: string) {
  const ids = new Set(blocks.map(block => block.id));
  let id = wanted.slice(0, 60), n = 2;
  while (ids.has(id)) id = `${wanted.slice(0, 58)}-${n++}`;
  return id;
}

function tags<T>(fn: () => T): T {
  try { return fn(); } catch (error) { if (error instanceof RegistrationError) throw new NativeDocumentError('DOCUMENT_TAGS', error.message); throw error; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function byOf(source: DocumentSource): SectionEdit['by'] {
  return source.provider !== 'cli' && source.sessionId ? { provider: source.provider, sessionId: `${source.provider}:${source.sessionId}` } : null;
}
function envOf(source: DocumentSource): Record<string, string> {
  if (!source.sessionId || !UUID.test(source.sessionId)) return {};
  return source.provider === 'claude' ? { CLAUDE_CODE_SESSION_ID: source.sessionId } : source.provider === 'codex' ? { CODEX_THREAD_ID: source.sessionId } : {};
}
