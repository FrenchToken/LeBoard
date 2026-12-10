// #530 + T3 Chat v2 parity: Claude Code / T3 Code–style multi-provider composer.
// Supports revision-safe per-thread drafts, live shared context pills (t3ContextBus),
// @page / @artifact / @ticket mention autocomplete right in the textarea,
// provider/model + optionDescriptors-driven effort & extra model options,
// interactive runtime/interaction mode toggles (default/plan, full-access/auto/approval-required),
// clear Steer-while-running vs Queue-after-active UX, live stop control, and read-only upgrade bar.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  BookMarked,
  Brain,
  Check,
  ChevronDown,
  Clock,
  Compass,
  Copy,
  FileCode2,
  FileText,
  Globe,
  LoaderCircle,
  Paperclip,
  Plus,
  Quote,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquareKanban,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import type { Provider } from '../../shared/contracts';
import type { CatalogueEntry } from '../../shared/catalogue';
import type {
  T3DispatchMode,
  T3InteractionMode,
  T3ModelOptionDescriptor,
  T3ModelOptionValue,
  T3ModelSelection,
  T3ProviderCatalog,
  T3RuntimeMode,
} from '../../shared/t3-chat';
import { ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { ensureCatalogue, useCatalogue } from '../lib/catalogue';
import { formatShortModel } from '../lib/t3ThreadTree';
import { T3_OPERATE_TOKEN_CMD } from '../lib/t3Timeline';
import { paths, useRoute } from '../router';
import { useWorkspaceOptional } from '../state/workspace';
import { ProviderGlyph } from './Glyphs';
import {
  applyT3MentionSelection,
  composeT3MessagePayload,
  filterT3MentionItems,
  NEW_AGENT_DRAFT_ID,
  parseT3MentionQuery,
  type T3ComposerAttachment,
  type T3MentionCandidate,
  type T3MentionTrigger,
} from '../lib/t3SideChannel';
import {
  addT3ThreadAttachment,
  buildTicketDispatchPrompt,
  claimPendingT3Context,
  clearT3ThreadAttachments,
  removeT3ThreadAttachment,
  usePendingT3Context,
  useT3ThreadAttachments,
  type TicketDispatchMode,
} from '../lib/t3ContextBus';
import { getClickyStudioSnapshot, subscribeClickyStudio } from '../lib/leclickyBridge';

export { composeT3MessagePayload, type T3ComposerAttachment };

export type T3ReasoningEffort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ResolvedReasoningOption {
  optionKey: string;
  levels: readonly T3ReasoningEffort[];
}

const KNOWN_EFFORT_LEVELS: readonly Exclude<T3ReasoningEffort, 'auto'>[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const REASONING_OPTION_IDS: ReadonlySet<string> = new Set(['effort', 'reasoningEffort', 'thought_level']);
const KNOWN_RUNTIME_MODES: readonly T3RuntimeMode[] = ['full-access', 'auto', 'auto-accept-edits', 'approval-required'];

const MAX_FILE_EXCERPT_CHARS = 12_000;
const TEXT_FILE_EXT_RE =
  /\.(txt|md|markdown|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|json|jsonl|ya?ml|toml|ini|env|py|rb|go|rs|java|c|cpp|h|hpp|sh|bash|zsh|sql|xml|svg|csv|tsv|log|diff|patch)$/iu;

const threadDrafts = new Map<string, string>();
const draftRevisions = new Map<string, number>();
const pendingSendThreads = new Set<string>();
const composerListeners = new Set<() => void>();
const focusListeners = new Map<string, Set<() => void>>();

const notifyComposerState = () => {
  for (const listener of [...composerListeners]) listener();
};

/** Appends a quoted snippet or text into a T3 thread's composer draft (works even before mount). */
export function appendT3Draft(threadId: string, snippet: string): void {
  if (!threadId || !snippet) return;
  const current = threadDrafts.get(threadId) ?? '';
  const separator = current.trim().length > 0 ? (current.endsWith('\n') ? '\n' : '\n\n') : '';
  const next = `${current}${separator}${snippet}`;
  threadDrafts.set(threadId, next);
  draftRevisions.set(threadId, (draftRevisions.get(threadId) ?? 0) + 1);
  notifyComposerState();
}

/** Focuses the mounted T3ChatComposer textarea for `threadId` and places the caret at the end. */
export function focusT3Composer(threadId: string): void {
  const trigger = () => {
    const listeners = focusListeners.get(threadId);
    if (!listeners) return;
    for (const fn of [...listeners]) fn();
  };
  trigger();
  if (typeof window !== 'undefined') window.requestAnimationFrame(trigger);
}

function toGlyph(raw: string | null | undefined): Provider {
  const value = (raw ?? '').toLowerCase();
  if (value.includes('claude')) return 'claude';
  if (value.includes('codex') || value.includes('openai')) return 'codex';
  if (value.includes('gemini') || value.includes('antigravity')) return 'gemini';
  return 'other';
}

function findSelectedProviderAndModel(
  providers: readonly T3ProviderCatalog[],
  selectedKey: string,
  currentProvider?: string | null,
  currentModel?: string | null,
) {
  let activeProvider: T3ProviderCatalog | undefined;
  let activeSlug: string | null = currentModel ?? null;

  if (selectedKey) {
    const sep = selectedKey.indexOf('::');
    if (sep > 0) {
      const instanceId = selectedKey.slice(0, sep);
      activeSlug = selectedKey.slice(sep + 2) || null;
      activeProvider = providers.find(item => item.id === instanceId);
    }
  } else if (currentProvider) {
    activeProvider = providers.find(item => item.id === currentProvider || item.provider === currentProvider);
  }

  const activeModel = activeSlug
    ? activeProvider?.models.find(m => m.slug === activeSlug || m.aliases?.includes(activeSlug))
    : undefined;
  return { activeProvider, activeModel, activeSlug };
}

/**
 * Resolves the wire option key (`effort` for Claude, `reasoningEffort` for Codex, `thought_level` for
 * Gemini/Antigravity) and supported reasoning levels from v0.1.13 `optionDescriptors`, with safe fallback.
 */
export function resolveReasoningOption(
  providers: readonly T3ProviderCatalog[],
  selectedKey: string,
  currentProvider?: string | null,
  currentModel?: string | null,
): ResolvedReasoningOption | null {
  const { activeProvider, activeModel, activeSlug } = findSelectedProviderAndModel(
    providers,
    selectedKey,
    currentProvider,
    currentModel,
  );

  if (activeModel?.optionDescriptors && activeModel.optionDescriptors.length > 0) {
    const desc = activeModel.optionDescriptors.find(
      item => item.role === 'reasoning' || REASONING_OPTION_IDS.has(item.id),
    );
    if (!desc) return null;
    const descriptorLevels = (desc.options ?? [])
      .map(opt => opt.id)
      .filter((id): id is Exclude<T3ReasoningEffort, 'auto'> =>
        (KNOWN_EFFORT_LEVELS as readonly string[]).includes(id),
      );
    const levels: T3ReasoningEffort[] =
      descriptorLevels.length > 0
        ? ['auto', ...descriptorLevels]
        : ['auto', 'low', 'medium', 'high', 'max'];
    return { optionKey: desc.id, levels };
  }

  const glyph = toGlyph(activeProvider?.provider ?? currentProvider);
  if (glyph === 'claude') return { optionKey: 'effort', levels: ['auto', 'low', 'medium', 'high', 'max'] };
  if (glyph === 'codex') return { optionKey: 'reasoningEffort', levels: ['auto', 'low', 'medium', 'high', 'max'] };
  if (glyph === 'gemini' && !(activeSlug ?? '').toLowerCase().includes('orchestrator')) {
    return { optionKey: 'thought_level', levels: ['auto', 'low', 'medium', 'high'] };
  }
  return null;
}

/** Returns non-reasoning option descriptors (e.g. `fastMode`, `serviceTier`) from `T3ProviderCatalog`. */
export function resolveExtraOptionDescriptors(
  providers: readonly T3ProviderCatalog[],
  selectedKey: string,
  currentProvider?: string | null,
  currentModel?: string | null,
): readonly T3ModelOptionDescriptor[] {
  const { activeModel } = findSelectedProviderAndModel(providers, selectedKey, currentProvider, currentModel);
  if (!activeModel?.optionDescriptors?.length) return [];
  return activeModel.optionDescriptors.filter(
    desc =>
      desc.role !== 'reasoning' &&
      !REASONING_OPTION_IDS.has(desc.id) &&
      (desc.type === 'boolean' || (desc.type === 'select' && (desc.options?.length ?? 0) > 0)),
  );
}

/** Returns the selectable runtime modes for the active provider, respecting `supportedRuntimeModes`. */
export function resolveSupportedRuntimeModes(
  providers: readonly T3ProviderCatalog[],
  selectedKey: string,
  currentProvider?: string | null,
): readonly T3RuntimeMode[] {
  const { activeProvider } = findSelectedProviderAndModel(providers, selectedKey, currentProvider, null);
  const supported = activeProvider?.supportedRuntimeModes;
  if (supported && supported.length > 0) {
    const filtered = supported.filter((mode): mode is T3RuntimeMode =>
      (KNOWN_RUNTIME_MODES as readonly string[]).includes(mode),
    );
    if (filtered.length > 0) return filtered;
  }
  return ['full-access', 'auto', 'approval-required'];
}

function normalizeRuntimeMode(raw: string | null | undefined): T3RuntimeMode {
  if (raw && (KNOWN_RUNTIME_MODES as readonly string[]).includes(raw)) return raw as T3RuntimeMode;
  return 'full-access';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function catalogueEntryPath(entry: CatalogueEntry): string {
  if (entry.store === 'artifact') return paths.artifacts(entry.id);
  if (entry.store === 'course') return paths.courses(entry.id);
  return paths.artifact(entry.id);
}

export interface T3TicketDispatchPayload {
  ticket: T3ComposerAttachment;
  mode: TicketDispatchMode;
  optionalNote: string;
  supervisorSubagents: readonly string[];
  composedPrompt: string;
  extraAttachments: readonly T3ComposerAttachment[];
  modelSelection?: T3ModelSelection;
  dispatchMode: T3DispatchMode;
  targetRunId?: string;
  runtimeMode?: T3RuntimeMode;
  interactionMode?: T3InteractionMode;
}

export interface T3ChatComposerProps {
  threadId: string;
  canOperate: boolean;
  working: boolean;
  activeRunId?: string | null;
  providers: readonly T3ProviderCatalog[];
  currentProvider?: string | null;
  currentModel?: string | null;
  currentModelOptions?: Record<string, T3ModelOptionValue>;
  currentRuntimeMode?: string | null;
  currentInteractionMode?: string | null;
  reconnecting?: boolean;
  onSend: (
    text: string,
    options: {
      modelSelection?: T3ModelSelection;
      dispatchMode: T3DispatchMode;
      targetRunId?: string;
      runtimeMode?: T3RuntimeMode;
      interactionMode?: T3InteractionMode;
    },
  ) => Promise<void>;
  /** Optional 4-mode ticket dispatch handler (Creator / Recommended / Supervisor / New agent). */
  onDispatchTicket?: (payload: T3TicketDispatchPayload) => Promise<void>;
  onStop?: () => Promise<void>;
  onReconnect?: () => Promise<void>;
  /** Optional custom placeholder (e.g. instant New Agent composer in the right side panel). */
  placeholder?: string;
  /** Optional custom error text when onSend fails (e.g. createFailed for New Agent creation). */
  sendFailedText?: string;
  /** Optional 1-click "New agent with these context pills" callback (used in Side Channel). */
  onLaunchNewWithContext?: (attachments: readonly T3ComposerAttachment[]) => void;
}

export function T3ChatComposer({
  threadId,
  canOperate,
  working,
  activeRunId = null,
  providers,
  currentProvider,
  currentModel,
  currentModelOptions,
  currentRuntimeMode,
  currentInteractionMode,
  reconnecting = false,
  onSend,
  onDispatchTicket,
  onStop,
  onReconnect,
  placeholder,
  sendFailedText,
  onLaunchNewWithContext,
}: T3ChatComposerProps) {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const c = t.t3chat;
  const route = useRoute();
  const catalogue = useCatalogue();
  const workspace = useWorkspaceOptional();
  const attachments = useT3ThreadAttachments(threadId);
  const pendingContext = usePendingT3Context();

  const primaryTicket = useMemo(
    () => attachments.find(item => item.kind === 'ticket') ?? null,
    [attachments],
  );
  const quoteSelections = useMemo(
    () => attachments.filter(item => item.kind === 'selection'),
    [attachments],
  );
  const otherChips = useMemo(
    () => attachments.filter(item => item.id !== primaryTicket?.id && item.kind !== 'selection'),
    [attachments, primaryTicket?.id],
  );

  const effectiveTicketMode: TicketDispatchMode = threadId === NEW_AGENT_DRAFT_ID ? 'new-agent' : 'creator';

  const [text, setText] = useState(() => threadDrafts.get(threadId) ?? '');
  const [selectedKey, setSelectedKey] = useState('');
  const [effort, setEffort] = useState<T3ReasoningEffort>('auto');
  const [extraOptions, setExtraOptions] = useState<Record<string, T3ModelOptionValue>>({});
  const [runtimeMode, setRuntimeMode] = useState<T3RuntimeMode>(() => normalizeRuntimeMode(currentRuntimeMode));
  const [runtimeTouched, setRuntimeTouched] = useState(false);
  const [planMode, setPlanMode] = useState(() => currentInteractionMode === 'plan');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState('');
  const [effortOpen, setEffortOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [artifactQuery, setArtifactQuery] = useState('');
  const [mentionTrigger, setMentionTrigger] = useState<T3MentionTrigger | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [dispatchMode, setDispatchMode] = useState<T3DispatchMode>('start_immediately');
  const [steerRunId, setSteerRunId] = useState<string | null>(null);
  const [sending, setSending] = useState(() => pendingSendThreads.has(threadId));
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [activeArtifact, setActiveArtifact] = useState(() => getClickyStudioSnapshot().activeArtifact);
  const [selectedElement, setSelectedElement] = useState(() => getClickyStudioSnapshot().selectedElement);

  useEffect(() => {
    return subscribeClickyStudio(snap => {
      setActiveArtifact(snap.activeArtifact);
      setSelectedElement(snap.selectedElement);
    });
  }, []);

  // Automatically claim any queued Talk-to-Agent-Anywhere context pills into this mounted composer.
  useEffect(() => {
    if (pendingContext.length > 0) {
      claimPendingT3Context(threadId);
    }
  }, [threadId, pendingContext.length]);

  const areaRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const effortRef = useRef<HTMLDivElement>(null);
  const attachRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeThreadRef = useRef(threadId);
  activeThreadRef.current = threadId;
  const wasWorkingRef = useRef(working);

  // Stay synchronized with in-flight sends and programmatic draft updates (e.g. Quote / Ask in side panel).
  useEffect(() => {
    const sync = () => {
      setSending(pendingSendThreads.has(threadId));
      const stored = threadDrafts.get(threadId) ?? '';
      setText(prev => (prev !== stored ? stored : prev));
    };
    sync();
    composerListeners.add(sync);
    return () => {
      composerListeners.delete(sync);
    };
  }, [threadId]);

  // Register focus listener so quote & Talk-to-Agent actions focus this exact composer cleanly.
  useEffect(() => {
    const focusSelf = () => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Ignore if element is not selectable yet.
      }
    };
    let set = focusListeners.get(threadId);
    if (!set) {
      set = new Set();
      focusListeners.set(threadId, set);
    }
    set.add(focusSelf);
    return () => {
      set?.delete(focusSelf);
      if (set && set.size === 0) focusListeners.delete(threadId);
    };
  }, [threadId]);

  const enabledProviders = useMemo(
    () => providers.filter(provider => provider.enabled && provider.models.length > 0),
    [providers],
  );

  const reasoningOption = useMemo(
    () => resolveReasoningOption(enabledProviders, selectedKey, currentProvider, currentModel),
    [enabledProviders, selectedKey, currentProvider, currentModel],
  );

  const extraDescriptors = useMemo(
    () => resolveExtraOptionDescriptors(enabledProviders, selectedKey, currentProvider, currentModel),
    [enabledProviders, selectedKey, currentProvider, currentModel],
  );

  const supportedRuntimeModes = useMemo(
    () => resolveSupportedRuntimeModes(enabledProviders, selectedKey, currentProvider),
    [enabledProviders, selectedKey, currentProvider],
  );

  // Restore saved draft & thread defaults when switching threads.
  useEffect(() => {
    setText(threadDrafts.get(threadId) ?? '');
    setSelectedKey('');
    const initialReasoning = reasoningOption ? currentModelOptions?.[reasoningOption.optionKey] : undefined;
    const syncedEffort: T3ReasoningEffort =
      typeof initialReasoning === 'string' && reasoningOption?.levels.includes(initialReasoning as T3ReasoningEffort)
        ? (initialReasoning as T3ReasoningEffort)
        : 'auto';
    setEffort(syncedEffort);
    setExtraOptions({});
    setRuntimeMode(normalizeRuntimeMode(currentRuntimeMode));
    setRuntimeTouched(false);
    setPlanMode(currentInteractionMode === 'plan');
    setPickerOpen(false);
    setEffortOpen(false);
    setAttachOpen(false);
    setModelFilter('');
    setArtifactQuery('');
    setMentionTrigger(null);
    setDispatchMode(working ? (activeRunId ? 'steer_active' : 'queue_after_active') : 'start_immediately');
    setSteerRunId(working && activeRunId ? activeRunId : null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, currentInteractionMode, currentRuntimeMode]);

  // Clear Steer vs Queue UX: auto-select Steer (or Queue) when a run starts; reset when it finishes.
  useEffect(() => {
    const started = working && !wasWorkingRef.current;
    const finished = !working && wasWorkingRef.current;
    wasWorkingRef.current = working;
    if (started) {
      if (activeRunId) {
        setDispatchMode('steer_active');
        setSteerRunId(activeRunId);
      } else {
        setDispatchMode('queue_after_active');
        setSteerRunId(null);
      }
    } else if (working && activeRunId && dispatchMode === 'steer_active' && !steerRunId) {
      setSteerRunId(activeRunId);
    } else if (finished && dispatchMode !== 'steer_active') {
      setDispatchMode('start_immediately');
    }
  }, [working, activeRunId, dispatchMode, steerRunId]);

  // Auto-grow textarea height smoothly.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 200)}px`;
  }, [text]);

  // Close popovers on Escape or outside click.
  useEffect(() => {
    if (!pickerOpen && !attachOpen && !effortOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (pickerOpen && pickerRef.current && !pickerRef.current.contains(target)) {
        setPickerOpen(false);
      }
      if (effortOpen && effortRef.current && !effortRef.current.contains(target)) {
        setEffortOpen(false);
      }
      if (attachOpen && attachRef.current && !attachRef.current.contains(target)) {
        setAttachOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPickerOpen(false);
        setEffortOpen(false);
        setAttachOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen, attachOpen, effortOpen]);

  // Ensure catalogue is loaded when either the attach menu or `@` mention menu opens.
  useEffect(() => {
    if (attachOpen || mentionTrigger !== null) ensureCatalogue();
  }, [attachOpen, mentionTrigger]);

  const showEffort = reasoningOption !== null;
  const effortLevels = reasoningOption?.levels ?? [];
  const effectiveEffort: T3ReasoningEffort =
    reasoningOption && reasoningOption.levels.includes(effort) ? effort : 'auto';

  const selectedModel = useMemo<T3ModelSelection | undefined>(() => {
    const opts: Record<string, T3ModelOptionValue> = {};
    if (reasoningOption && effectiveEffort !== 'auto') {
      opts[reasoningOption.optionKey] = effectiveEffort;
    }
    for (const desc of extraDescriptors) {
      const val = extraOptions[desc.id];
      if (val !== undefined) opts[desc.id] = val;
    }
    const hasOpts = Object.keys(opts).length > 0;
    if (selectedKey) {
      const sep = selectedKey.indexOf('::');
      if (sep <= 0) return undefined;
      const instanceId = selectedKey.slice(0, sep);
      const model = selectedKey.slice(sep + 2);
      const provider = enabledProviders.find(item => item.id === instanceId);
      if (!provider || !model) return undefined;
      return {
        provider: provider.provider,
        instanceId: provider.id,
        model,
        ...(hasOpts ? { options: opts } : {}),
      };
    }
    if (hasOpts && currentProvider && currentModel) {
      const matchingProv = enabledProviders.find(
        p => p.provider === currentProvider || p.id === currentProvider,
      );
      return {
        provider: matchingProv?.provider ?? currentProvider,
        ...(matchingProv ? { instanceId: matchingProv.id } : {}),
        model: currentModel,
        options: opts,
      };
    }
    return undefined;
  }, [selectedKey, enabledProviders, reasoningOption, effectiveEffort, extraDescriptors, extraOptions, currentProvider, currentModel]);

  const selectedLabel = useMemo(() => {
    if (selectedKey) {
      const sep = selectedKey.indexOf('::');
      const instanceId = sep > 0 ? selectedKey.slice(0, sep) : '';
      const slug = sep > 0 ? selectedKey.slice(sep + 2) : '';
      const prov = enabledProviders.find(item => item.id === instanceId);
      const modelObj = prov?.models.find(m => m.slug === slug);
      return {
        provider: prov?.provider ?? currentProvider ?? null,
        label: formatShortModel(modelObj?.name ?? slug),
      };
    }
    return {
      provider: currentProvider ?? null,
      label: currentModel ? formatShortModel(currentModel) : c.threadDefaultModel,
    };
  }, [selectedKey, enabledProviders, currentProvider, currentModel, c.threadDefaultModel]);

  const totalModelCount = useMemo(
    () => enabledProviders.reduce((sum, prov) => sum + prov.models.length, 0),
    [enabledProviders],
  );

  const filteredProviders = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return enabledProviders;
    return enabledProviders
      .map(prov => ({
        ...prov,
        models: prov.models.filter(
          m =>
            m.name.toLowerCase().includes(q) ||
            m.slug.toLowerCase().includes(q) ||
            prov.label.toLowerCase().includes(q),
        ),
      }))
      .filter(prov => prov.models.length > 0);
  }, [enabledProviders, modelFilter]);

  // Describe the current La Régie page (if the user is viewing a Board page outside /agents).
  const currentBoardPage = useMemo(() => {
    if (typeof window === 'undefined') return null;
    if (route.view === 'agents' || window.location.pathname.startsWith('/t3')) return null;
    const path = `${window.location.pathname}${window.location.search}`;
    const rawTitle = document.title.replace(/\s+[·—–-]\s+(?:LeBoard|La Régie)$/iu, '').trim();
    const label = rawTitle || path;
    return { label, path };
  }, [route]);

  const makeCurrentPageAttachment = (): T3ComposerAttachment | null => {
    if (!currentBoardPage) return null;
    const blockLabel = selectedElement?.domId
      ? `#${selectedElement.domId}`
      : selectedElement?.sectionHeading
        ? selectedElement.sectionHeading.slice(0, 28)
        : null;
    return {
      id: `page:${activeArtifact?.pageId ?? currentBoardPage.path}:${selectedElement?.domId ?? ''}`,
      kind: 'page',
      label: blockLabel
        ? `${activeArtifact?.title || currentBoardPage.label} · ${blockLabel}`
        : (activeArtifact?.title || currentBoardPage.label),
      path: currentBoardPage.path,
      pageId: activeArtifact?.pageId,
      pageVersion: activeArtifact?.pageVersion,
      domId: selectedElement?.domId ?? undefined,
      sectionHeading: selectedElement?.sectionHeading ?? undefined,
      summary: selectedElement?.text ? selectedElement.text.slice(0, 260) : undefined,
    };
  };

  // Candidates for `@page`, `@artifact`, and `@ticket` inline mention autocomplete.
  const mentionCandidates = useMemo<T3MentionCandidate[]>(() => {
    const list: T3MentionCandidate[] = [];
    const currentPageAtt = makeCurrentPageAttachment();
    if (currentPageAtt) {
      list.push({
        id: currentPageAtt.id,
        kind: 'page',
        label: currentPageAtt.label,
        subtitle: currentPageAtt.path,
        searchText: `page current ${currentPageAtt.label} ${currentPageAtt.path ?? ''}`,
        attachment: currentPageAtt,
      });
    }
    const entries = catalogue.data?.entries ?? [];
    for (const entry of entries) {
      const path = catalogueEntryPath(entry);
      const label = entry.title || entry.id;
      list.push({
        id: `artifact:${entry.key}`,
        kind: 'artifact',
        label,
        subtitle: entry.project ?? entry.store,
        searchText: `artifact ${label} ${entry.id} ${entry.project ?? ''} ${entry.summary ?? ''}`,
        attachment: {
          id: `artifact:${entry.key}`,
          kind: 'artifact',
          label,
          path,
          summary: entry.summary,
        },
      });
    }
    const tickets = workspace?.snapshot?.tickets ?? [];
    for (const ticket of tickets) {
      if (ticket.status.toLowerCase() === 'closed' || ticket.status.toLowerCase() === 'done') continue;
      const num = typeof ticket.number === 'number' ? `#${ticket.number}` : '';
      const label = num ? `${num} ${ticket.title}` : ticket.title;
      const path = paths.tickets(ticket.id);
      list.push({
        id: `ticket:${ticket.id}`,
        kind: 'ticket',
        label,
        subtitle: [ticket.status, ticket.repository].filter(Boolean).join(' · ') || undefined,
        searchText: `ticket ${num} ${ticket.number ?? ''} ${ticket.id} ${ticket.title} ${ticket.status ?? ''} ${ticket.repository ?? ''}`,
        attachment: {
          id: `ticket:${ticket.id}`,
          kind: 'ticket',
          label,
          path,
          ticketId: ticket.id,
          ticketNumber: ticket.number ?? null,
          ticketStatus: ticket.status ?? null,
          repository: ticket.repository ?? null,
          summary: ticket.body?.slice(0, 600),
        },
      });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBoardPage, activeArtifact, selectedElement, catalogue.data?.entries, workspace?.snapshot?.tickets]);

  const mentionMatches = useMemo(() => {
    if (!mentionTrigger) return [];
    return filterT3MentionItems(mentionCandidates, mentionTrigger, 8);
  }, [mentionCandidates, mentionTrigger]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionTrigger?.category, mentionTrigger?.query]);

  const matchingArtifacts = useMemo(() => {
    const entries = catalogue.data?.entries ?? [];
    const q = artifactQuery.trim().toLowerCase();
    const filtered = q
      ? entries.filter(entry =>
          [entry.title, entry.project ?? '', entry.summary ?? '', entry.id]
            .join(' ')
            .toLowerCase()
            .includes(q),
        )
      : entries;
    return filtered.slice(0, 8);
  }, [catalogue.data?.entries, artifactQuery]);

  const addAttachment = (item: T3ComposerAttachment) => {
    addT3ThreadAttachment(threadId, item);
  };

  const removeAttachment = (id: string) => {
    removeT3ThreadAttachment(threadId, id);
  };

  const attachCurrentPage = () => {
    const att = makeCurrentPageAttachment();
    if (!att) return;
    addAttachment(att);
    setAttachOpen(false);
    areaRef.current?.focus();
  };

  const attachArtifact = (entry: CatalogueEntry) => {
    const path = catalogueEntryPath(entry);
    addAttachment({
      id: `artifact:${entry.key}`,
      kind: 'artifact',
      label: entry.title || entry.id,
      path,
      summary: entry.summary,
    });
    setAttachOpen(false);
    setArtifactQuery('');
    areaRef.current?.focus();
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const picked = Array.from(fileList).slice(0, 6);
    for (const file of picked) {
      const isText = file.type.startsWith('text/') || file.type === 'application/json' || TEXT_FILE_EXT_RE.test(file.name);
      let content: string | undefined;
      let truncated = false;
      if (isText) {
        try {
          const raw = await file.text();
          truncated = raw.length > MAX_FILE_EXCERPT_CHARS;
          content = raw.slice(0, MAX_FILE_EXCERPT_CHARS);
        } catch {
          content = undefined;
        }
      }
      addAttachment({
        id: `file:${file.name}:${file.size}:${file.lastModified}`,
        kind: 'file',
        label: file.name,
        content,
        truncated,
        meta: `${formatBytes(file.size)}${file.type ? `, ${file.type}` : ''}`,
      });
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
    setAttachOpen(false);
    areaRef.current?.focus();
  };

  const updateText = (next: string, cursor?: number) => {
    setText(next);
    const nextRev = (draftRevisions.get(threadId) ?? 0) + 1;
    draftRevisions.set(threadId, nextRev);
    if (next) threadDrafts.set(threadId, next);
    else threadDrafts.delete(threadId);
    if (error) setError(null);
    const caret = cursor ?? areaRef.current?.selectionStart ?? next.length;
    setMentionTrigger(parseT3MentionQuery(next, caret));
  };

  const pickMention = (candidate: T3MentionCandidate) => {
    if (!mentionTrigger) return;
    addAttachment(candidate.attachment);
    const { nextText, nextCursor } = applyT3MentionSelection(text, mentionTrigger);
    setMentionTrigger(null);
    updateText(nextText, nextCursor);
    window.requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(nextCursor, nextCursor);
      } catch {
        // Ignore if not selectable.
      }
    });
  };

  const selectMode = (mode: T3DispatchMode) => {
    setDispatchMode(mode);
    if (mode === 'steer_active') {
      setSteerRunId(activeRunId ?? null);
    } else {
      setSteerRunId(null);
    }
    if (error) setError(null);
  };

  const cycleRuntimeMode = () => {
    const idx = supportedRuntimeModes.indexOf(runtimeMode);
    const next = supportedRuntimeModes[(idx + 1) % supportedRuntimeModes.length] ?? 'full-access';
    setRuntimeMode(next);
    setRuntimeTouched(true);
  };

  const submit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || sending || !canOperate) return;
    const submittedThread = threadId;
    const submittedRev = draftRevisions.get(submittedThread) ?? 0;
    const modeToSend: T3DispatchMode = working || dispatchMode === 'steer_active' ? dispatchMode : 'start_immediately';
    const targetRunId = modeToSend === 'steer_active' ? (steerRunId ?? activeRunId ?? undefined) : undefined;
    const payloadText = composeT3MessagePayload(trimmed, attachments, planMode);

    if (pendingSendThreads.has(submittedThread)) return;
    pendingSendThreads.add(submittedThread);
    notifyComposerState();
    setError(null);
    setMentionTrigger(null);
    try {
      if (primaryTicket && onDispatchTicket) {
        const extraAttachments = attachments.filter(item => item.id !== primaryTicket.id);
        const composedPrompt = buildTicketDispatchPrompt({
          ticket: primaryTicket,
          mode: effectiveTicketMode,
          optionalNote: trimmed,
          supervisorSubagents: [],
          extraAttachments,
          planMode,
        });
        await onDispatchTicket({
          ticket: primaryTicket,
          mode: effectiveTicketMode,
          optionalNote: trimmed,
          supervisorSubagents: [],
          composedPrompt,
          extraAttachments,
          modelSelection: selectedModel,
          dispatchMode: modeToSend,
          ...(targetRunId ? { targetRunId } : {}),
          ...(runtimeTouched ? { runtimeMode } : {}),
          interactionMode: planMode ? 'plan' : 'default',
        });
      } else {
        await onSend(payloadText, {
          modelSelection: selectedModel,
          dispatchMode: modeToSend,
          ...(targetRunId ? { targetRunId } : {}),
          ...(runtimeTouched ? { runtimeMode } : {}),
          interactionMode: planMode ? 'plan' : 'default',
        });
      }
      if ((draftRevisions.get(submittedThread) ?? 0) === submittedRev) {
        threadDrafts.delete(submittedThread);
        clearT3ThreadAttachments(submittedThread);
        notifyComposerState();
        if (activeThreadRef.current === submittedThread) {
          setText('');
          setDispatchMode(working ? (activeRunId ? 'steer_active' : 'queue_after_active') : 'start_immediately');
          setSteerRunId(working && activeRunId ? activeRunId : null);
          areaRef.current?.focus();
        }
      }
    } catch (caught) {
      if (activeThreadRef.current === submittedThread) {
        if (caught instanceof ApiFailure && caught.code === 'T3_RUN_ENDED') {
          setError(c.runEnded);
          setDispatchMode('start_immediately');
          setSteerRunId(null);
        } else if (caught instanceof Error && caught.name === 'T3ComposerMessageError') {
          setError(caught.message);
        } else {
          setError(sendFailedText ?? c.sendFailed);
        }
      }
    } finally {
      pendingSendThreads.delete(submittedThread);
      notifyComposerState();
    }
  };

  const stop = async () => {
    if (stopping || !canOperate || !onStop) return;
    setStopping(true);
    setError(null);
    try {
      await onStop();
    } catch {
      setError(c.stopFailed);
    } finally {
      setStopping(false);
    }
  };

  const copyCommand = () => {
    void navigator.clipboard?.writeText(T3_OPERATE_TOKEN_CMD).then(() => {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    }, () => undefined);
  };

  if (!canOperate) {
    return (
      <div className="t3comp t3comp--readonly" data-t3-composer="readonly">
        <div className="t3comp__ro-head">
          <Terminal size={14} aria-hidden="true" />
          <span>{c.readOnlyHint}</span>
        </div>
        <div className="t3comp__cmd-row">
          <code className="t3comp__cmd-code">{T3_OPERATE_TOKEN_CMD}</code>
          <button type="button" className="btn btn--secondary btn--sm" onClick={copyCommand}>
            {copiedCmd ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copiedCmd ? c.copied : c.copyCommand}
          </button>
          {onReconnect ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={reconnecting}
              onClick={() => void onReconnect()}
              data-t3-reconnect
            >
              <RefreshCw size={13} className={reconnecting ? 'spin' : undefined} aria-hidden="true" />
              {reconnecting ? c.reconnecting : c.reconnect}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const canSteer = Boolean(activeRunId || steerRunId);
  const canSend = (Boolean(text.trim()) || attachments.length > 0) && !sending;

  const effortLabel = (lvl: T3ReasoningEffort) => {
    switch (lvl) {
      case 'low':
        return c.effortLow;
      case 'medium':
        return c.effortMedium;
      case 'high':
        return c.effortHigh;
      case 'xhigh':
        return c.effortXHigh;
      case 'max':
        return c.effortMax;
      default:
        return c.effortAuto;
    }
  };

  const runtimeLabel = (mode: T3RuntimeMode) => {
    switch (mode) {
      case 'auto':
        return c.runtimeAuto;
      case 'auto-accept-edits':
        return c.runtimeAutoAccept;
      case 'approval-required':
        return c.runtimeApproval;
      default:
        return c.fullAccessBadge;
    }
  };

  const placeholderText =
    working && dispatchMode === 'steer_active'
      ? c.steerPlaceholder
      : working && dispatchMode === 'queue_after_active'
        ? c.queuePlaceholder
        : primaryTicket
          ? (fr
              ? 'Message optionnel — ou Entrée pour lancer le ticket…'
              : 'Optional note — or press Enter to launch ticket…')
          : quoteSelections.length > 0
            ? (fr
                ? 'Ajouter des précisions sur cette citation…'
                : 'Add details about this quote…')
            : (placeholder ?? c.composerPlaceholder);

  const activeDispatchHint =
    dispatchMode === 'steer_active'
      ? c.steerHint
      : dispatchMode === 'queue_after_active'
        ? c.queueHint
        : c.nowHint;

  return (
    <form
      className="t3comp"
      data-t3-composer="operate"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="t3comp__box">
        {mentionTrigger ? (
          <div
            className="t3comp__mention-menu"
            role="listbox"
            aria-label={c.mentionHint}
            data-t3-mention-menu
          >
            <div className="t3comp__mention-head">
              <span>{c.mentionHint}</span>
              <span className="t3comp__mention-cats">
                <span className={mentionTrigger.category === 'page' ? 'is-active' : undefined}>@page</span>
                <span className={mentionTrigger.category === 'artifact' ? 'is-active' : undefined}>@artifact</span>
                <span className={mentionTrigger.category === 'ticket' ? 'is-active' : undefined}>@ticket</span>
              </span>
            </div>
            {mentionMatches.length === 0 ? (
              <p className="t3comp__attach-empty">{c.mentionEmpty}</p>
            ) : (
              <div className="t3comp__mention-list">
                {mentionMatches.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={idx === mentionIndex}
                    className={`t3comp__mention-item${idx === mentionIndex ? ' is-focused' : ''}`}
                    data-t3-mention-option={item.id}
                    onMouseEnter={() => setMentionIndex(idx)}
                    onMouseDown={event => {
                      event.preventDefault();
                      pickMention(item);
                    }}
                  >
                    {item.kind === 'page' ? (
                      <Globe size={13} aria-hidden="true" />
                    ) : item.kind === 'artifact' ? (
                      <BookMarked size={13} aria-hidden="true" />
                    ) : (
                      <SquareKanban size={13} aria-hidden="true" />
                    )}
                    <span className="t3comp__attach-copy">
                      <span className="t3comp__attach-title">{item.label}</span>
                      {item.subtitle ? <span className="t3comp__attach-sub">{item.subtitle}</span> : null}
                    </span>
                    <span className="t3comp__mention-kind">
                      {item.kind === 'page'
                        ? c.mentionPage
                        : item.kind === 'artifact'
                          ? c.mentionArtifact
                          : c.mentionTicket}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {attachments.length > 0 ? (
          <div className="t3comp__attached" data-t3-attachments>
            {primaryTicket ? (
              <div
                className="t3comp__quote-card is-ticket"
                data-t3-attachment-kind="ticket"
                data-t3-quoted-ticket={primaryTicket.ticketId ?? primaryTicket.id}
              >
                <div className="t3comp__quote-head">
                  <span className="t3comp__quote-icon" aria-hidden="true">
                    <SquareKanban size={13} />
                  </span>
                  <span className="t3comp__quote-title" title={primaryTicket.path || primaryTicket.url || primaryTicket.label}>
                    {primaryTicket.label}
                  </span>
                  {primaryTicket.project || primaryTicket.status || primaryTicket.ticketStatus ? (
                    <span className="t3comp__quote-meta">
                      {[primaryTicket.project, primaryTicket.status ?? primaryTicket.ticketStatus]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="t3comp__quote-dismiss"
                    aria-label={`${c.attachRemove}: ${primaryTicket.label}`}
                    onClick={() => removeAttachment(primaryTicket.id)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
                {primaryTicket.quotedText ? (
                  <p className="t3comp__quote-excerpt is-quoted">“{primaryTicket.quotedText}”</p>
                ) : primaryTicket.summary ? (
                  <p className="t3comp__quote-excerpt">{primaryTicket.summary}</p>
                ) : null}
              </div>
            ) : null}

            {quoteSelections.map(item => (
              <div
                key={item.id}
                className="t3comp__quote-card is-selection"
                data-t3-attachment-kind="selection"
                data-t3-quoted-selection
              >
                <div className="t3comp__quote-head">
                  <span className="t3comp__quote-icon" aria-hidden="true">
                    <Quote size={12} />
                  </span>
                  <span className="t3comp__quote-title" title={item.path || item.sourceLabel || item.label}>
                    {item.sourceLabel || item.label}
                  </span>
                  <button
                    type="button"
                    className="t3comp__quote-dismiss"
                    aria-label={`${c.attachRemove}: ${item.label}`}
                    onClick={() => removeAttachment(item.id)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
                {item.excerpt || item.summary ? (
                  <p className="t3comp__quote-excerpt is-quoted">“{item.excerpt ?? item.summary}”</p>
                ) : null}
              </div>
            ))}

            {otherChips.length > 0 || (onLaunchNewWithContext && !primaryTicket) ? (
              <div className="t3comp__chips">
                {otherChips.map(item => (
                  <span key={item.id} className="t3comp__chip" data-t3-attachment-kind={item.kind}>
                    {item.kind === 'page' ? (
                      <Globe size={12} aria-hidden="true" />
                    ) : item.kind === 'artifact' ? (
                      <BookMarked size={12} aria-hidden="true" />
                    ) : item.kind === 'ticket' ? (
                      <SquareKanban size={12} aria-hidden="true" />
                    ) : (
                      <FileCode2 size={12} aria-hidden="true" />
                    )}
                    <span className="t3comp__chip-label" title={item.path || item.meta || item.label}>
                      {item.label}
                    </span>
                    <button
                      type="button"
                      className="t3comp__chip-remove"
                      aria-label={`${c.attachRemove}: ${item.label}`}
                      onClick={() => removeAttachment(item.id)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                {onLaunchNewWithContext && !primaryTicket ? (
                  <button
                    type="button"
                    className="t3comp__chip t3comp__chip--action"
                    data-t3-new-with-context
                    onClick={() => onLaunchNewWithContext(attachments)}
                  >
                    <Plus size={11} aria-hidden="true" />
                    <span>{c.newThreadWithContext}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {working ? (
          <div className="t3comp__live-dispatch" data-t3-dispatch-banner>
            <div className="t3comp__dispatch" role="group" aria-label="Dispatch mode" data-t3-dispatch-modes>
              {([...(canSteer ? ['steer_active' as const] : []), 'queue_after_active' as const, 'start_immediately' as const] as const).map(
                mode => (
                  <button
                    key={mode}
                    type="button"
                    className={`t3comp__mode${dispatchMode === mode ? ' is-active' : ''} is-${mode}`}
                    aria-pressed={dispatchMode === mode}
                    onClick={() => selectMode(mode)}
                    data-t3-dispatch={mode}
                  >
                    {mode === 'steer_active' ? (
                      <Zap size={11} aria-hidden="true" />
                    ) : mode === 'queue_after_active' ? (
                      <Clock size={11} aria-hidden="true" />
                    ) : (
                      <ArrowUp size={11} aria-hidden="true" />
                    )}
                    <span>
                      {mode === 'start_immediately'
                        ? c.dispatchNow
                        : mode === 'queue_after_active'
                          ? c.dispatchQueue
                          : c.dispatchSteer}
                    </span>
                  </button>
                ),
              )}
            </div>
            <span className="t3comp__dispatch-hint">{activeDispatchHint}</span>
          </div>
        ) : null}

        <textarea
          ref={areaRef}
          data-guide-id="agents-composer"
          className="t3comp__input composer__input--grow"
          rows={1}
          value={text}
          placeholder={placeholderText}
          aria-label={placeholderText}
          disabled={sending}
          data-t3-composer-input
          onChange={event => updateText(event.target.value, event.target.selectionStart ?? undefined)}
          onClick={event => {
            const el = event.currentTarget;
            setMentionTrigger(parseT3MentionQuery(el.value, el.selectionStart ?? el.value.length));
          }}
          onKeyDown={event => {
            if (mentionTrigger && mentionMatches.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setMentionIndex(i => (i + 1) % mentionMatches.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setMentionIndex(i => (i - 1 + mentionMatches.length) % mentionMatches.length);
                return;
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                const picked = mentionMatches[Math.min(mentionIndex, mentionMatches.length - 1)];
                if (picked) pickMention(picked);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setMentionTrigger(null);
                return;
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />

        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={event => void handleFilesSelected(event.target.files)}
        />

        <div className="t3comp__bar">
          <div className="t3comp__controls">
            {/* + Attach page / artifact / local files */}
            <div className="t3comp__attach" ref={attachRef}>
              <button
                type="button"
                className={`t3comp__icon-pill${attachOpen ? ' is-open' : ''}${attachments.length > 0 ? ' has-items' : ''}`}
                aria-haspopup="menu"
                aria-expanded={attachOpen}
                aria-label={c.attachLabel}
                title={c.attachLabel}
                data-t3-attach-btn
                onClick={() => {
                  setAttachOpen(open => !open);
                  setPickerOpen(false);
                  setEffortOpen(false);
                }}
              >
                <Paperclip size={13} aria-hidden="true" />
              </button>

              {attachOpen ? (
                <div className="t3comp__attach-menu" role="menu" aria-label={c.attachLabel} data-t3-attach-menu>
                  {currentBoardPage ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="t3comp__attach-item"
                      data-t3-attach-current-page
                      onClick={attachCurrentPage}
                    >
                      <Globe size={13} aria-hidden="true" />
                      <span className="t3comp__attach-copy">
                        <span className="t3comp__attach-title">{c.attachCurrentPage}</span>
                        <span className="t3comp__attach-sub">{currentBoardPage.label}</span>
                      </span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    role="menuitem"
                    className="t3comp__attach-item"
                    data-t3-attach-files
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span className="t3comp__attach-copy">
                      <span className="t3comp__attach-title">{c.attachLocalFiles}</span>
                    </span>
                  </button>

                  <div className="t3comp__attach-sep" role="separator" />
                  <div className="t3comp__attach-search">
                    <Search size={12} aria-hidden="true" />
                    <input
                      type="text"
                      value={artifactQuery}
                      placeholder={c.attachArtifactSearch}
                      aria-label={c.attachArtifactSearch}
                      data-t3-attach-search
                      onChange={event => setArtifactQuery(event.target.value)}
                    />
                  </div>
                  <div className="t3comp__attach-list">
                    {matchingArtifacts.length === 0 ? (
                      <p className="t3comp__attach-empty">{c.attachNoMatches}</p>
                    ) : (
                      matchingArtifacts.map(entry => (
                        <button
                          key={entry.key}
                          type="button"
                          role="menuitem"
                          className="t3comp__attach-item"
                          data-t3-attach-artifact={entry.key}
                          onClick={() => attachArtifact(entry)}
                        >
                          <BookMarked size={13} aria-hidden="true" />
                          <span className="t3comp__attach-copy">
                            <span className="t3comp__attach-title">{entry.title || entry.id}</span>
                            {entry.project ? (
                              <span className="t3comp__attach-sub">{entry.project}</span>
                            ) : null}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Provider + Model + extra optionDescriptors picker */}
            {enabledProviders.length > 0 ? (
              <div className="t3comp__picker" ref={pickerRef}>
                <button
                  type="button"
                  className={`t3comp__picker-btn${pickerOpen ? ' is-open' : ''}`}
                  aria-haspopup="listbox"
                  aria-expanded={pickerOpen}
                  aria-label={c.modelPickerAria}
                  onClick={() => {
                    setPickerOpen(open => !open);
                    setAttachOpen(false);
                    setEffortOpen(false);
                  }}
                  data-t3-model-select
                >
                  <ProviderGlyph provider={toGlyph(selectedLabel.provider)} size={13} />
                  <span className="t3comp__picker-label">{selectedLabel.label}</span>
                  <ChevronDown size={13} className="t3comp__picker-chev" aria-hidden="true" />
                </button>

                {pickerOpen ? (
                  <div className="t3comp__menu" role="listbox" aria-label={c.modelPickerAria}>
                    {totalModelCount >= 8 ? (
                      <div className="t3comp__attach-search">
                        <Search size={12} aria-hidden="true" />
                        <input
                          type="text"
                          value={modelFilter}
                          placeholder={c.modelSearchPlaceholder}
                          aria-label={c.modelSearchPlaceholder}
                          onChange={event => setModelFilter(event.target.value)}
                        />
                      </div>
                    ) : null}

                    {showEffort ? (
                      <div className="t3comp__effort" role="group" aria-label={c.effortLabel} data-t3-effort-group>
                        <span className="t3comp__effort-label">{c.effortLabel}</span>
                        <div className="t3comp__effort-pills">
                          {effortLevels.map(level => (
                            <button
                              key={level}
                              type="button"
                              className={`t3comp__effort-btn${effectiveEffort === level ? ' is-active' : ''}`}
                              aria-pressed={effectiveEffort === level}
                              data-t3-effort={level}
                              onClick={() => setEffort(level)}
                            >
                              {effortLabel(level)}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {extraDescriptors.length > 0 ? (
                      <div className="t3comp__effort" role="group" aria-label={c.modelOptionsTitle} data-t3-extra-options>
                        <span className="t3comp__effort-label">{c.modelOptionsTitle}</span>
                        <div className="t3comp__effort-pills">
                          {extraDescriptors.map(desc => {
                            const currentVal = extraOptions[desc.id] ?? desc.currentValue ?? desc.defaultValue;
                            if (desc.type === 'boolean') {
                              const on = currentVal === true;
                              return (
                                <button
                                  key={desc.id}
                                  type="button"
                                  className={`t3comp__effort-btn${on ? ' is-active' : ''}`}
                                  aria-pressed={on}
                                  data-t3-extra-opt={desc.id}
                                  onClick={() => setExtraOptions(prev => ({ ...prev, [desc.id]: !on }))}
                                >
                                  {desc.label ?? desc.id}
                                </button>
                              );
                            }
                            return (
                              <select
                                key={desc.id}
                                className="t3comp__opt-select"
                                aria-label={desc.label ?? desc.id}
                                value={String(currentVal ?? '')}
                                onChange={event => setExtraOptions(prev => ({ ...prev, [desc.id]: event.target.value }))}
                              >
                                {(desc.options ?? []).map(opt => (
                                  <option key={opt.id} value={opt.id}>
                                    {desc.label ? `${desc.label}: ` : ''}{opt.label ?? opt.id}
                                  </option>
                                ))}
                              </select>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    <button
                      type="button"
                      role="option"
                      aria-selected={selectedKey === ''}
                      className={`t3comp__option${selectedKey === '' ? ' is-selected' : ''}`}
                      onClick={() => {
                        setSelectedKey('');
                        setExtraOptions({});
                        setPickerOpen(false);
                      }}
                    >
                      <ProviderGlyph provider={toGlyph(currentProvider)} size={13} />
                      <span className="t3comp__option-main">
                        <span className="t3comp__option-name">{c.threadDefaultModel}</span>
                        {currentModel ? (
                          <span className="t3comp__option-sub">{formatShortModel(currentModel)}</span>
                        ) : null}
                      </span>
                      {selectedKey === '' ? <Check size={13} className="t3comp__option-check" aria-hidden="true" /> : null}
                    </button>

                    {filteredProviders.map(provider => (
                      <div key={provider.id} className="t3comp__group">
                        <div className="t3comp__group-label">
                          <ProviderGlyph provider={toGlyph(provider.provider)} size={12} />
                          <span>{provider.label}</span>
                        </div>
                        {provider.models.map(model => {
                          const key = `${provider.id}::${model.slug}`;
                          const active = selectedKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`t3comp__option${active ? ' is-selected' : ''}`}
                              onClick={() => {
                                setSelectedKey(key);
                                setExtraOptions({});
                                const nextOpt = resolveReasoningOption(enabledProviders, key, currentProvider, currentModel);
                                if (!nextOpt || !nextOpt.levels.includes(effort)) setEffort('auto');
                                setPickerOpen(false);
                              }}
                            >
                              <span className="t3comp__option-name">{model.name}</span>
                              {active ? <Check size={13} className="t3comp__option-check" aria-hidden="true" /> : null}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Dedicated 1-click Reasoning Effort / Thinking-level selector pill */}
            {showEffort ? (
              <div className="t3comp__picker" ref={effortRef}>
                <button
                  type="button"
                  className={`t3comp__pill-btn${effectiveEffort !== 'auto' ? ' is-active' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={effortOpen}
                  title={c.effortLabel}
                  data-t3-effort-trigger
                  onClick={() => {
                    setEffortOpen(open => !open);
                    setPickerOpen(false);
                    setAttachOpen(false);
                  }}
                >
                  <Brain size={12} aria-hidden="true" />
                  <span>{effortLabel(effectiveEffort)}</span>
                </button>
                {effortOpen ? (
                  <div className="t3comp__effort-popover" role="menu" aria-label={c.effortLabel}>
                    {effortLevels.map(level => (
                      <button
                        key={level}
                        type="button"
                        role="menuitemradio"
                        aria-checked={effectiveEffort === level}
                        className={`t3comp__effort-btn${effectiveEffort === level ? ' is-active' : ''}`}
                        data-t3-effort-quick={level}
                        onClick={() => {
                          setEffort(level);
                          setEffortOpen(false);
                        }}
                      >
                        {effortLabel(level)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Plan vs Default interaction mode toggle */}
            <button
              type="button"
              className={`t3comp__pill-btn${planMode ? ' is-active' : ''}`}
              aria-pressed={planMode}
              title={c.planModeHint}
              data-t3-plan-toggle
              onClick={() => setPlanMode(prev => !prev)}
            >
              <Compass size={12} aria-hidden="true" />
              <span>{c.planMode}</span>
            </button>

            {/* Interactive Runtime / Permission mode toggle (full-access / auto / approval-required) */}
            <button
              type="button"
              className={`t3comp__pill-btn t3comp__runtime-btn${runtimeMode !== 'full-access' ? ' is-active' : ''}`}
              title={c.runtimeMode}
              aria-label={`${c.runtimeMode}: ${runtimeLabel(runtimeMode)}`}
              data-t3-access-badge
              data-t3-runtime-mode={runtimeMode}
              onClick={cycleRuntimeMode}
            >
              {runtimeMode === 'approval-required' ? (
                <ShieldAlert size={11} aria-hidden="true" />
              ) : runtimeMode === 'auto' || runtimeMode === 'auto-accept-edits' ? (
                <Sparkles size={11} aria-hidden="true" />
              ) : (
                <ShieldCheck size={11} aria-hidden="true" />
              )}
              <span>{runtimeLabel(runtimeMode)}</span>
            </button>
          </div>

          <div className="t3comp__actions">
            {working ? (
              <button
                type="button"
                className="t3comp__stop-btn"
                disabled={stopping}
                onClick={() => void stop()}
                data-t3-stop
              >
                {stopping ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Square size={11} aria-hidden="true" />}
                <span>{stopping ? c.stopping : c.stop}</span>
              </button>
            ) : null}
            <button
              type="submit"
              className={`t3comp__send-btn${canSend ? ' is-ready' : ''}${working && dispatchMode === 'steer_active' ? ' is-steer' : working && dispatchMode === 'queue_after_active' ? ' is-queue' : ''}`}
              disabled={!canSend}
              aria-label={
                sending
                  ? c.sending
                  : working && dispatchMode === 'steer_active'
                    ? c.dispatchSteer
                    : working && dispatchMode === 'queue_after_active'
                      ? c.dispatchQueue
                      : c.send
              }
              title={
                sending
                  ? c.sending
                  : working && dispatchMode === 'steer_active'
                    ? c.dispatchSteer
                    : working && dispatchMode === 'queue_after_active'
                      ? c.dispatchQueue
                      : c.send
              }
              data-t3-send
            >
              {sending ? (
                <LoaderCircle size={15} className="spin" aria-hidden="true" />
              ) : working && dispatchMode === 'steer_active' ? (
                <Zap size={15} aria-hidden="true" />
              ) : working && dispatchMode === 'queue_after_active' ? (
                <Clock size={15} aria-hidden="true" />
              ) : (
                <ArrowUp size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
      {error ? <p className="t3comp__error" role="alert">{error}</p> : null}
    </form>
  );
}
