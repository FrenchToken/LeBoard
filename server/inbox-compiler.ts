import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CalibrationAction,
  CardQualityGuardResult,
  CardQualityIssue,
  CompiledInboxResult,
  ConceptCalibration,
  FactVerificationResult,
  InboxIntent,
  LockedFact,
  VisualComparisonSpec,
  WikiSignalReceipt,
} from '../shared/inbox-compiler';
import { InboxIntentSchema } from '../shared/inbox-compiler';
import type { AdaptiveLearnerProfile } from '../shared/knowledge-os';
import { parseFrontMatter } from './wiki-folder';

/*
 * Closed-Loop Inbox Compiler & Mechanical Quality Guard.
 *
 * 1. Deterministic knowledge calibration (0 ms): reads Owner's Wiki folder,
 *    AdaptiveQuestioning profile (degrees 0..4 + Error Book), and recent Inbox answers.
 * 2. Editorial Visual Compiler:
 *    - Degree 0–1 / Error Book: injects a real theme-aware comparative SVG/HTML preview
 *      with a concrete numeric example, translates raw technical jargon into plain French,
 *      eliminates duplicate context paragraphs, and strictly preserves every locked fact.
 *    - Degree 3–4 (mastered): compresses to a 2-line brief + direct options (5–10 s read).
 * 3. Mechanical Quality Guard: runs before any card reaches Owner's Inbox and refuses
 *    text-only Study decisions, duplicate standsNow/scenario walls, or undefined jargon.
 * 4. Closed-Loop Wiki & Learner Profile writer: when Owner downvotes or signals confusion
 *    on an Inbox card, records an Error Book entry + dated Wiki adaptation note.
 */

export interface JargonEntry {
  key: string;
  pattern: RegExp;
  label: string;
  plainFr: string;
  plainEn: string;
  exampleFr: string;
  conceptHints: string[];
}

export const KNOWN_JARGON: readonly JargonEntry[] = [
  {
    key: 'rmse',
    pattern: /\bRMSE\b/i,
    label: 'RMSE',
    plainFr: 'erreur moyenne quadratique (l’écart typique entre le score estimé et le vrai score)',
    plainEn: 'root-mean-square error (typical gap between estimated and true score)',
    exampleFr: 'si la vraie perte est de 3,0 pts et l’estimation donne 3,6 pts, l’écart est de 0,6 pt',
    conceptHints: ['evals', 'metrics', 'statistics', 'calibration'],
  },
  {
    key: 'p95',
    pattern: /\bp95\b/i,
    label: 'p95',
    plainFr: 'erreur maximale observée dans 950 tirages sur 1 000',
    plainEn: 'worst-case error across 950 out of 1,000 draws',
    exampleFr: 'p95 = ±1,16 pt veut dire que 95 % du temps on ne dépasse pas 1,16 pt d’erreur',
    conceptHints: ['evals', 'statistics', 'quantiles'],
  },
  {
    key: 'post-hoc',
    pattern: /\bpost-hoc\b/i,
    label: 'post-hoc',
    plainFr: 'changé après coup, une fois les résultats déjà vus',
    plainEn: 'adjusted after seeing the results',
    exampleFr: 'modifier le seuil après avoir vu les scores casse la rigueur du test',
    conceptHints: ['evals', 'statistics', 'methodology'],
  },
  {
    key: 'int8_bad',
    pattern: /\bint8_bad\b/i,
    label: 'int8_bad',
    plainFr: 'version compressée volontairement cassée (test témoin pour vérifier que l’alerte sonne)',
    plainEn: 'intentionally broken INT8 export used as a negative control',
    exampleFr: 'un export compressé qui perd 6,6 pts et doit être bloqué automatiquement',
    conceptHints: ['quantization', 'int8', 'evals'],
  },
  {
    key: 'clips-stratifies',
    pattern: /\bclips?\s+stratifi[eé]s?\b/i,
    label: 'clips stratifiés',
    plainFr: 'tirage classique réparti équitablement sur chaque mois de l’année',
    plainEn: 'standard baseline sampling evenly spread across months',
    exampleFr: 'prendre le même nombre d’images dans chacun des 8 mois sans cibler les désaccords',
    conceptHints: ['sampling', 'evals'],
  },
  {
    key: 'kill-threshold',
    pattern: /\bKILL\s+sur\s*[±+-]?\s*0[.,]0\d+/i,
    label: 'KILL sur ±0,010',
    plainFr: 'règle d’arrêt fixée à l’avance : on rejette si l’erreur dépasse ±1 point',
    plainEn: 'pre-committed stop rule: reject if error exceeds ±1 point',
    exampleFr: 'si plus de 5 % des tirages dépassent ±1 pt d’écart, la promesse 100× est rejetée',
    conceptHints: ['evals', 'statistics'],
  },
];

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const normalizeForTokens = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9%±.,]+/g, ' ')
    .trim();

const tokenSet = (text: string): Set<string> =>
  new Set(normalizeForTokens(text).split(/\s+/).filter(w => w.length >= 3));

const extractNumbers = (text: string): string[] => {
  const matches = text.match(/\d[\d\s\u00a0\u202f.,]*/g) ?? [];
  return matches
    .map(m => m.replace(/[\s\u00a0\u202f]+/g, '').replace(/,/g, '.').replace(/\.+$/, ''))
    .filter(n => n.length > 0 && /\d/.test(n));
};

function jaccardSimilarity(a: string, b: string): number {
  const sa = tokenSet(a);
  const sb = tokenSet(b);
  if (sa.size < 4 || sb.size < 4) return 0;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

/** Reads every Markdown entry from the Wiki folder (0 ms local fs read). */
export function scanWikiEntries(wikiRoot: string | null | undefined): Map<string, { slug: string; title: string; summary: string; topics: string[]; body: string }> {
  const map = new Map<string, { slug: string; title: string; summary: string; topics: string[]; body: string }>();
  if (!wikiRoot || !existsSync(wikiRoot)) return map;
  let files: string[] = [];
  try {
    files = readdirSync(wikiRoot).filter(f => f.endsWith('.md') && !['index.md', 'log.md', 'readme.md'].includes(f.toLowerCase()));
  } catch {
    return map;
  }
  for (const file of files) {
    try {
      const raw = readFileSync(join(wikiRoot, file), 'utf8');
      const parsed = parseFrontMatter(raw);
      const slug = file.replace(/\.md$/i, '').toLowerCase();
      const title = typeof parsed.data.title === 'string' ? parsed.data.title : slug;
      const summary = typeof parsed.data.summary === 'string' ? parsed.data.summary : '';
      const rawTopics = Array.isArray(parsed.data.topics) ? parsed.data.topics.filter((t): t is string => typeof t === 'string') : [];
      const entry = { slug, title, summary, topics: rawTopics.map(t => t.toLowerCase()), body: parsed.body };
      map.set(slug, entry);
      for (const topic of entry.topics) map.set(topic, entry);
    } catch {
      continue;
    }
  }
  return map;
}

export interface CalibrationDeps {
  wikiRoot?: string | null;
  learnerProfile?: (query: { concepts?: string[]; query?: string }) => AdaptiveLearnerProfile;
  recentAnswered?: () => Array<{
    id: string;
    title: string;
    ask: string;
    concepts?: string[];
    answeredAt?: string | null;
    answerSummary?: string | null;
  }>;
}

/**
 * Stage 1 (0 ms deterministic): calibrates every concept against Owner's Wiki,
 * Board mastery degrees (0..4), and Error Book, and checks for duplicate answered cards.
 */
export function calibrateAgainstKnowledge(
  intent: InboxIntent,
  deps: CalibrationDeps,
): {
  calibration: ConceptCalibration[];
  deduplicated: boolean;
  existingRequestId: string | null;
  existingAnswerSummary: string | null;
} {
  const wiki = scanWikiEntries(deps.wikiRoot);
  const profile = deps.learnerProfile?.({ concepts: intent.concepts, query: `${intent.title} ${intent.ask}` });
  const briefById = new Map((profile?.briefs ?? []).map(c => [c.conceptId.toLowerCase(), c]));
  const openErrors = profile?.topErrors ?? [];

  const calibration: ConceptCalibration[] = intent.concepts.map(rawId => {
    const id = rawId.toLowerCase();
    const brief = briefById.get(id);
    const wikiEntry = wiki.get(id) ?? null;
    const degree = (brief?.degree ?? 0) as 0 | 1 | 2 | 3 | 4;
    const matchingErrors = openErrors.filter(e => e.conceptId.toLowerCase() === id);
    const inErrorBook = matchingErrors.length > 0 || (brief?.activeErrors?.length ?? 0) > 0;
    const errorPatterns = [
      ...matchingErrors.map(e => e.pattern),
      ...(brief?.activeErrors ?? []).map(e => e.pattern),
    ].filter((v, i, arr) => arr.indexOf(v) === i);

    let action: CalibrationAction;
    if (degree <= 1 || inErrorBook || !wikiEntry) {
      action = 'visual-scaffold';
    } else if (degree === 2) {
      action = 'brief-reminder';
    } else {
      action = 'compress';
    }

    return {
      conceptId: rawId,
      degree,
      wikiPresent: Boolean(wikiEntry),
      wikiSlug: wikiEntry?.slug ?? null,
      wikiSummary: wikiEntry?.summary || null,
      inErrorBook,
      errorPatterns,
      action,
    };
  });

  // Deduplicate against recent answered cards (within 7 days, >= 0.72 overlap on title+ask)
  let deduplicated = false;
  let existingRequestId: string | null = null;
  let existingAnswerSummary: string | null = null;
  const nowMs = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const intentSig = `${intent.title} ${intent.ask}`;
  for (const prev of deps.recentAnswered?.() ?? []) {
    if (prev.answeredAt && nowMs - Date.parse(prev.answeredAt) > sevenDaysMs) continue;
    const sim = jaccardSimilarity(intentSig, `${prev.title} ${prev.ask}`);
    if (sim >= 0.72) {
      deduplicated = true;
      existingRequestId = prev.id;
      existingAnswerSummary = prev.answerSummary ?? null;
      break;
    }
  }

  return { calibration, deduplicated, existingRequestId, existingAnswerSummary };
}

/**
 * Deterministic fact-lock verifier: every numeric value in `lockedFacts` must appear
 * intact in the compiled card text or visual HTML. Zero altered or dropped numbers.
 */
export function verifyLockedFacts(lockedFacts: readonly LockedFact[], renderedText: string): FactVerificationResult {
  if (!lockedFacts.length) return { ok: true, checkedCount: 0, missingFacts: [] };
  const hayNums = new Set(extractNumbers(renderedText));
  const hayNorm = renderedText.replace(/[\s\u00a0\u202f]+/g, ' ').replace(/,/g, '.').toLowerCase();
  const missingFacts: Array<{ id: string; value: string }> = [];

  for (const fact of lockedFacts) {
    const nums = extractNumbers(fact.value);
    if (nums.length > 0) {
      const allPresent = nums.every(n => hayNums.has(n));
      if (!allPresent) missingFacts.push({ id: fact.id, value: fact.value });
    } else {
      const needle = fact.value.replace(/[\s\u00a0\u202f]+/g, ' ').replace(/,/g, '.').toLowerCase();
      if (!hayNorm.includes(needle)) missingFacts.push({ id: fact.id, value: fact.value });
    }
  }

  return {
    ok: missingFacts.length === 0,
    checkedCount: lockedFacts.length,
    missingFacts,
  };
}

/** Checks whether a card document contains at least one genuine visual block or preview. */
function cardHasVisual(doc: Record<string, unknown>): boolean {
  if (typeof doc.visualHtml === 'string' && doc.visualHtml.trim().length > 0) return true;
  const hasOptionVisual = (options: unknown): boolean =>
    Array.isArray(options) && options.some(opt => {
      if (!opt || typeof opt !== 'object') return false;
      const o = opt as Record<string, unknown>;
      return (typeof o.previewHtml === 'string' && o.previewHtml.trim().length > 0)
        || (Array.isArray(o.metrics) && o.metrics.length > 0);
    });
  if (hasOptionVisual(doc.options)) return true;
  if (Array.isArray(doc.parts) && doc.parts.some(part => {
    if (!part || typeof part !== 'object') return false;
    const p = part as Record<string, unknown>;
    return (typeof p.visualHtml === 'string' && p.visualHtml.trim().length > 0) || hasOptionVisual(p.options);
  })) return true;
  const preview = doc.preview as Record<string, unknown> | undefined;
  if (preview && typeof preview === 'object') {
    const today = preview.today as Record<string, unknown> | undefined;
    if (today && typeof today.html === 'string' && today.html.trim().length > 40) return true;
    if (today && typeof today.mediaSrc === 'string' && today.mediaSrc.trim().length > 0) return true;
  }
  const hasVisualInBlocks = (blocks: unknown): boolean => {
    if (!Array.isArray(blocks)) return false;
    return blocks.some(b => {
      if (!b || typeof b !== 'object') return false;
      const t = (b as { type?: unknown }).type;
      return t === 'bars' || t === 'diagram' || t === 'html' || t === 'media';
    });
  };
  if (hasVisualInBlocks(doc.content)) return true;
  const decision = doc.decision as Record<string, unknown> | undefined;
  if (decision && typeof decision === 'object') {
    if (decision.timing && typeof decision.timing === 'object') return true;
    const lenses = Array.isArray(decision.lenses) ? decision.lenses : [];
    for (const lens of lenses) {
      const cells = Array.isArray((lens as { cells?: unknown }).cells) ? (lens as { cells: unknown[] }).cells : [];
      for (const cell of cells) {
        if (hasVisualInBlocks((cell as { blocks?: unknown }).blocks)) return true;
      }
    }
  }
  return false;
}

function collectCardVisibleText(doc: Record<string, unknown>): string {
  const chunks: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.trim()) chunks.push(v);
  };
  push(doc.title);
  push(doc.ask);
  push(doc.comesFrom);
  push(doc.standsNow);
  push(doc.why);
  const decision = doc.decision as Record<string, unknown> | undefined;
  if (decision) {
    push(decision.scenario);
    const lenses = Array.isArray(decision.lenses) ? decision.lenses : [];
    for (const lens of lenses) {
      const cells = Array.isArray((lens as { cells?: unknown }).cells) ? (lens as { cells: unknown[] }).cells : [];
      for (const cell of cells) {
        push((cell as { summary?: unknown }).summary);
        const blocks = Array.isArray((cell as { blocks?: unknown }).blocks) ? (cell as { blocks: unknown[] }).blocks : [];
        for (const b of blocks) push((b as { text?: unknown }).text);
      }
    }
  }
  const options = Array.isArray(doc.options) ? doc.options : [];
  for (const o of options) {
    push((o as { label?: unknown }).label);
    push((o as { consequence?: unknown }).consequence);
  }
  return chunks.join('\n');
}

/**
 * Stage 3 — Mechanical Quality Guard (runs before a card reaches Owner's Inbox):
 * Refuses:
 * 1. Text-only Study/Decision cards (`document.decision` or high-learning dense decision with 0 visuals).
 * 2. Obvious prose duplication between `standsNow` and `decision.scenario`.
 * 3. Undefined technical/statistical jargon when the concept is degree 0–1 (not mastered in Wiki/profile).
 */
export function validateInboxCardQuality(
  doc: unknown,
  options?: {
    masteredConcepts?: ReadonlySet<string>;
    wikiEntries?: ReadonlyMap<string, unknown>;
  },
): CardQualityGuardResult {
  if (!doc || typeof doc !== 'object') return { ok: true, issues: [] };
  const record = doc as Record<string, unknown>;
  const issues: CardQualityIssue[] = [];

  const isStudyDecision = Boolean(record.decision);
  const visibleText = collectCardVisibleText(record);
  const isDenseHighLearningDecision =
    record.purpose === 'decision'
    && record.learning === 'high'
    && Array.isArray(record.options)
    && record.options.length >= 2
    && visibleText.length >= 420;

  // 1. Refuse 100%-text Study/Decision cards with zero visual/diagram/bars/preview
  if ((isStudyDecision || isDenseHighLearningDecision) && !cardHasVisual(record)) {
    issues.push({
      code: 'CARD_STUDY_NO_VISUAL',
      message:
        'Cette carte de décision est 100 % texte sans aucun visuel (preview HTML/SVG, barres comparatives, diagramme ou média). Ajoute un visuel concret avec un exemple numérique ou compile la carte via POST /api/inbox/compile.',
    });
  }

  // 2. Refuse duplicate standsNow / decision.scenario paragraphs
  const standsNow = typeof record.standsNow === 'string' ? record.standsNow.trim() : '';
  const scenario = typeof (record.decision as { scenario?: unknown } | undefined)?.scenario === 'string'
    ? ((record.decision as { scenario: string }).scenario).trim()
    : '';
  if (standsNow.length >= 60 && scenario.length >= 60) {
    const sim = jaccardSimilarity(standsNow, scenario);
    const numsA = new Set(extractNumbers(standsNow));
    const numsB = new Set(extractNumbers(scenario));
    let sharedNums = 0;
    for (const n of numsA) if (numsB.has(n)) sharedNums += 1;
    if (sim >= 0.38 || sharedNums >= 3) {
      issues.push({
        code: 'CARD_DUPLICATE_PROSE',
        message:
          'standsNow et decision.scenario répètent les mêmes chiffres et paragraphes. Garde une seule synthèse courte dans standsNow et laisse le visuel porter les chiffres.',
      });
    }
  }

  // 3. Refuse undefined technical jargon when not mastered in Wiki/profile and not glossed in `terms`
  if (record.purpose === 'decision' && (isStudyDecision || isDenseHighLearningDecision || visibleText.length >= 280)) {
    const terms = Array.isArray(record.terms)
      ? record.terms
        .map(t => (t && typeof t === 'object' && typeof (t as { term?: unknown }).term === 'string' ? (t as { term: string }).term.toLowerCase() : ''))
        .filter(Boolean)
      : [];
    const mastered = options?.masteredConcepts ?? new Set<string>();
    const wiki = options?.wikiEntries ?? new Map<string, unknown>();

    const undefinedJargon: string[] = [];
    for (const entry of KNOWN_JARGON) {
      if (!entry.pattern.test(visibleText)) continue;
      // If mastered or covered by an existing Wiki entry for that concept, allow terse jargon
      const isMastered = entry.conceptHints.some(h => mastered.has(h) || wiki.has(h));
      if (isMastered) continue;
      // Check if explicitly defined in `terms[]`
      const definedInTerms = terms.some(t => t.includes(entry.key) || entry.pattern.test(t));
      if (definedInTerms) continue;
      // Check inline gloss in plain words (e.g. "RMSE (erreur moyenne...)" or "p95 = erreur max dans 950 tirages", never "p95 = 0,0116")
      const inlineGlossRe = new RegExp(`${entry.pattern.source}\\s*(?:\\([^\\d\\n)]{10,}\\)|[=:]\\s*[a-zA-ZÀ-ÿ][^\\d\\n]{10,})`, 'i');
      if (inlineGlossRe.test(visibleText)) continue;
      undefinedJargon.push(entry.label);
    }

    if (undefinedJargon.length >= 2 || (undefinedJargon.length >= 1 && isStudyDecision)) {
      issues.push({
        code: 'CARD_UNDEFINED_JARGON',
        message: `Termes techniques non définis et non maîtrisés dans le Wiki/profil : ${undefinedJargon.join(', ')}. Traduis-les en français simple avec un petit exemple numérique ou déclare-les dans document.terms.`,
        terms: undefinedJargon,
      });
    }
  }

  return { ok: issues.length === 0, issues };
}

/* ───────────── Stage 2: Editorial Visual HTML/SVG Builder ───────────── */

function toneColor(tone: 'danger' | 'warning' | 'success' | 'accent' | 'neutral'): { bar: string; ink: string } {
  switch (tone) {
    case 'danger': return { bar: 'rgba(220,38,38,0.82)', ink: 'var(--danger-ink, #b91c1c)' };
    case 'warning': return { bar: 'rgba(217,119,6,0.85)', ink: 'var(--warn-ink, #b45309)' };
    case 'success': return { bar: 'rgba(22,163,74,0.85)', ink: 'var(--live-ink, #15803d)' };
    case 'accent': return { bar: 'var(--accent)', ink: 'var(--accent)' };
    default: return { bar: 'var(--text-3)', ink: 'var(--text-2)' };
  }
}

function buildVisualComparisonHtml(
  spec: VisualComparisonSpec,
  optionHighlight?: { label: string; points: string[] } | null,
  lang: 'fr' | 'en' = 'fr',
): string {
  const targetPct = spec.targetValue !== undefined
    ? Math.max(4, Math.min(92, Math.round((spec.targetValue / spec.maxValue) * 1000) / 10))
    : null;

  const rowsHtml = spec.rows.map(row => {
    const pct = Math.max(4, Math.min(100, Math.round((row.value / spec.maxValue) * 1000) / 10));
    // Never paint a bar that exceeds the target threshold in misleading "pass" green.
    const effectiveTone =
      spec.targetValue !== undefined && row.tone === 'success' && row.value > spec.targetValue
        ? 'accent'
        : row.tone;
    const palette = toneColor(effectiveTone);
    return `<div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12.5px;margin-bottom:4px">
        <span>${escapeHtml(row.label)}</span>
        <span style="font-family:var(--mono);font-weight:700;color:${palette.ink}">${escapeHtml(row.valueLabel)}</span>
      </div>
      <div style="position:relative;height:12px;border-radius:6px;background:var(--bg);overflow:hidden">
        <div style="position:relative;z-index:1;height:100%;width:${pct}%;border-radius:6px;background:${palette.bar}"></div>
        ${targetPct !== null ? `<div style="position:absolute;z-index:2;left:0;top:0;bottom:0;width:${targetPct}%;background:rgba(16,185,129,0.12);border-right:2px dashed var(--live-ink, #15803d);pointer-events:none"></div>` : ''}
      </div>
    </div>`;
  }).join('\n');

  const bottomBox = optionHighlight
    ? `<div style="border:1.5px solid var(--live-ink, #15803d);border-radius:10px;padding:11px 13px;background:var(--surface);display:flex;flex-direction:column;gap:7px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--live-ink, #15803d)">${escapeHtml(optionHighlight.label)}</div>
        ${optionHighlight.points.map((pt, i) => `<div style="display:flex;gap:8px;align-items:flex-start;font-size:12.5px;line-height:1.38">
          <span style="background:var(--live-soft, rgba(16,185,129,0.16));color:var(--live-ink, #15803d);font-weight:700;padding:1px 6px;border-radius:5px;flex-shrink:0">${i + 1}</span>
          <span>${escapeHtml(pt)}</span>
        </div>`).join('\n')}
      </div>`
    : `<div style="border:1px dashed var(--line);border-radius:10px;padding:10px 13px;background:var(--surface)">
        <div style="font-size:12.5px;font-weight:600;color:var(--text);margin-bottom:2px">${lang === 'fr' ? 'Sélectionne un choix' : 'Select a choice'}</div>
        <div style="font-size:12px;color:var(--text-2);line-height:1.4">${lang === 'fr' ? 'Tu verras ici exactement ce qui change dans ta fiche et ta décision.' : 'See the concrete impact of each option right here.'}</div>
      </div>`;

  return `<div style="font-family:var(--font);color:var(--text);padding:12px 14px;display:flex;flex-direction:column;gap:12px;background:var(--bg)">
  <div>
    <div style="font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-2);margin-bottom:4px">${escapeHtml(spec.kicker)}</div>
    <div style="font-size:14px;font-weight:700;line-height:1.35;margin-bottom:10px">${escapeHtml(spec.heading)}${spec.targetLabel ? ` <span style="color:var(--live-ink, #15803d)">(${escapeHtml(spec.targetLabel)})</span>` : ''}</div>
    <div style="position:relative;border:1px solid var(--line);border-radius:10px;background:var(--surface);padding:12px 12px 10px;display:flex;flex-direction:column;gap:11px">
      ${rowsHtml}
      <div style="font-size:12px;color:var(--text-2);border-top:1px solid var(--line);padding-top:8px;line-height:1.45"><b>${lang === 'fr' ? 'Exemple concret :' : 'Concrete example:'}</b> ${escapeHtml(spec.concreteExample)}</div>
    </div>
  </div>
  ${bottomBox}
</div>`;
}

function buildFallbackFactsVisualHtml(
  lockedFacts: readonly LockedFact[],
  lang: 'fr' | 'en',
): string {
  const cards = lockedFacts.slice(0, 6).map(f => `<div style="border:1px solid var(--line);border-radius:8px;padding:9px 11px;background:var(--surface)">
    <div style="font-size:11px;color:var(--text-2);margin-bottom:2px">${escapeHtml(f.label)}</div>
    <div style="font-family:var(--mono);font-size:16px;font-weight:700;color:var(--text)">${escapeHtml(f.value)}${f.unit ? ` ${escapeHtml(f.unit)}` : ''}</div>
    <div style="font-size:10.5px;color:var(--text-3);margin-top:2px">${escapeHtml(f.source)}</div>
  </div>`).join('\n');
  return `<div style="font-family:var(--font);color:var(--text);padding:12px 14px;display:flex;flex-direction:column;gap:10px;background:var(--bg)">
  <div style="font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-2)">${lang === 'fr' ? 'Faits mesurés verrouillés' : 'Locked measured facts'}</div>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">${cards}</div>
</div>`;
}

/** Translates raw jargon terms in plain prose when the concept is degree 0–1. */
function translateJargonForLearner(text: string, lang: 'fr' | 'en'): string {
  let out = text;
  out = out.replace(/\bRMSE\b/gi, lang === 'fr' ? 'erreur moyenne' : 'typical error');
  out = out.replace(/\bp95\b/gi, lang === 'fr' ? 'erreur max dans 95 % des cas' : '95th-percentile error');
  out = out.replace(/\bpost-hoc\b/gi, lang === 'fr' ? 'changé après coup' : 'changed after the fact');
  out = out.replace(/\bint8_bad\b/gi, lang === 'fr' ? 'version compressée cassée' : 'broken INT8 control');
  out = out.replace(/\bclips?\s+stratifi[eé]s?\b/gi, lang === 'fr' ? 'tirage classique par mois' : 'standard monthly sampling');
  out = out.replace(/\bKILL\s+sur\s*±?0[.,]010\b/gi, lang === 'fr' ? 'règle d’arrêt à ±1 point' : '±1-point stop rule');
  return out;
}

/**
 * Stage 2 — Compiles a raw worker `InboxIntent` into a clean, calibrated, visual,
 * fact-locked `board.question/1` document adapted to Owner's Wiki & mastery degrees.
 */
export function compileInboxIntent(rawIntent: unknown, deps: CalibrationDeps): CompiledInboxResult {
  const intent = InboxIntentSchema.parse(rawIntent);
  const { calibration, deduplicated, existingRequestId, existingAnswerSummary } = calibrateAgainstKnowledge(intent, deps);

  const needsVisualScaffold = calibration.some(c => c.action === 'visual-scaffold' || c.action === 'brief-reminder');
  const compilerMode = needsVisualScaffold ? 'visual-scaffold' : 'compressed-mastered';

  const cleanContext = needsVisualScaffold
    ? translateJargonForLearner(intent.rawContext, intent.lang)
    : intent.rawContext;

  // Keep standsNow short and crisp (<= 280 chars), never duplicating a second wall of text
  const sentences = cleanContext.split(/(?<=[.!?])\s+/).filter(Boolean);
  const comesFrom = (sentences[0] ?? cleanContext).slice(0, 260);
  const standsNow = (sentences.slice(1, 3).join(' ') || cleanContext).slice(0, 300);

  const options = (intent.options ?? []).map(o => ({
    id: o.id,
    label: needsVisualScaffold ? translateJargonForLearner(o.label, intent.lang) : o.label,
    ...(o.consequence ? { consequence: needsVisualScaffold ? translateJargonForLearner(o.consequence, intent.lang) : o.consequence } : {}),
    ...(o.recommendedReason ? { recommended: { reason: needsVisualScaffold ? translateJargonForLearner(o.recommendedReason, intent.lang) : o.recommendedReason } } : {}),
  }));

  let preview: Record<string, unknown> | undefined;
  if (needsVisualScaffold) {
    const todayHtml = intent.visual
      ? buildVisualComparisonHtml(intent.visual, null, intent.lang)
      : buildFallbackFactsVisualHtml(intent.lockedFacts, intent.lang);
    const previewOptions: Record<string, { caption: string; html: string; height: number }> = {};
    for (const o of intent.options ?? []) {
      const points = (o.impactPoints && o.impactPoints.length > 0)
        ? o.impactPoints.map(p => translateJargonForLearner(p, intent.lang))
        : [translateJargonForLearner(o.consequence ?? o.label, intent.lang)];
      previewOptions[o.id] = {
        caption: `${intent.lang === 'fr' ? 'Aperçu' : 'Preview'} · ${translateJargonForLearner(o.label, intent.lang).slice(0, 80)}`,
        html: intent.visual
          ? buildVisualComparisonHtml(intent.visual, { label: translateJargonForLearner(o.label, intent.lang), points }, intent.lang)
          : buildFallbackFactsVisualHtml(intent.lockedFacts, intent.lang),
        height: 440,
      };
    }
    preview = {
      today: {
        caption: intent.lang === 'fr'
          ? 'Chiffres mesurés · sélectionne un choix pour voir ce qui change'
          : 'Measured numbers · select a choice to preview the impact',
        html: todayHtml,
        height: 440,
      },
      options: previewOptions,
    };
  }

  // Ensure every locked fact is visibly represented in the card (in visual HTML or concise standsNow)
  const doc: Record<string, unknown> = {
    schema: 'board.question/1',
    format: intent.kind === 'prediction' ? 'predict' : options.length >= 2 ? 'choose' : 'open',
    purpose: intent.kind === 'prediction' ? 'practice' : 'decision',
    importance: intent.importance,
    learning: needsVisualScaffold ? intent.learning : 'low',
    subject: intent.subject,
    concepts: intent.concepts,
    title: intent.title,
    ask: needsVisualScaffold ? translateJargonForLearner(intent.ask, intent.lang) : intent.ask,
    comesFrom,
    standsNow,
    ...(preview ? { preview } : {}),
    ...(options.length >= 2 ? { options } : {}),
    accepts: { text: true },
  };

  // Verify every locked fact survived intact in the compiled card (including preview HTML)
  const fullRenderedText = [
    String(doc.title ?? ''),
    String(doc.ask ?? ''),
    String(doc.comesFrom ?? ''),
    String(doc.standsNow ?? ''),
    JSON.stringify(doc.options ?? []),
    JSON.stringify(doc.preview ?? ''),
  ].join('\n');

  const factVerification = verifyLockedFacts(intent.lockedFacts, fullRenderedText);
  const masteredConcepts = new Set(calibration.filter(c => c.degree >= 3).map(c => c.conceptId.toLowerCase()));
  const wikiEntries = scanWikiEntries(deps.wikiRoot);
  const guard = validateInboxCardQuality(doc, { masteredConcepts, wikiEntries });

  return {
    deduplicated,
    existingRequestId,
    existingAnswerSummary,
    calibration,
    compilerMode,
    document: doc,
    factVerification,
    guard,
  };
}

/* ───────────── Stage 4: Closed-Loop Wiki & Learner Profile Feedback ───────────── */

const CONFUSION_WORD_RE = /\b(pas\s+compris|comprends?\s+rien|trop\s+dense|jargon|moche|illisible|confus|flou|perdu|unclear|confusing|jargon|dense|too\s+much\s+text)\b/i;

export interface LearningSignalDeps {
  wikiRoot: string | null | undefined;
  recordErrorBook: (input: {
    conceptId: string;
    pattern: string;
    wrongMentalModel: string;
    correctMechanism: string;
    triggerContext?: string;
    exampleRef?: string;
  }) => { id: string };
  recordFsrs?: (input: {
    conceptId: string;
    rating: 1 | 2 | 3 | 4;
    source: string;
    ref?: string;
    note?: string;
  }) => void;
}

/**
 * Records a structured closed-loop learning signal when Owner answers a card or clicks 👎 /
 * leaves a confusion cue: updates Error Book / FSRS AND appends a dated adaptation note to
 * the living Wiki (`knowledge/wiki/<slug>.md` or `_inbox-signals.md`).
 */
export function recordInboxLearningSignal(
  input: {
    cardId: string;
    concepts: string[];
    signalKind: 'downvote' | 'confusion-answer' | 'prediction-answer';
    userWords: string;
    cardTitle?: string | null;
    nowIso?: string;
  },
  deps: LearningSignalDeps,
): WikiSignalReceipt[] {
  const concepts = input.concepts.length ? input.concepts : ['general-inbox-clarity'];
  const dateStr = (input.nowIso ?? new Date().toISOString()).slice(0, 10);
  const isConfusion = input.signalKind === 'downvote' || CONFUSION_WORD_RE.test(input.userWords);
  const receipts: WikiSignalReceipt[] = [];

  for (const conceptId of concepts) {
    let errorBookId: string | null = null;
    let fsrsUpdated = false;
    const adaptationRule = isConfusion
      ? 'Prochaine carte sur ce concept : 1 visuel comparatif obligatoire + petit exemple numérique concret, zéro jargon nu.'
      : 'Concept activé par réponse directe : vérifier la rétention sur un cas concret sans murs de texte.';

    try {
      if (isConfusion) {
        const entry = deps.recordErrorBook({
          conceptId,
          pattern: `Carte Inbox trop dense ou jargon non traduit (${input.cardTitle?.slice(0, 80) || input.cardId})`,
          wrongMentalModel: input.userWords.trim().slice(0, 400) || 'Blocage de compréhension sur la carte Inbox.',
          correctMechanism: adaptationRule,
          triggerContext: `inbox:${input.signalKind}`,
          exampleRef: input.cardId,
        });
        errorBookId = entry.id;
        deps.recordFsrs?.({
          conceptId,
          rating: 1,
          source: 'inbox-signal',
          ref: input.cardId,
          note: input.userWords.trim().slice(0, 200),
        });
        fsrsUpdated = Boolean(deps.recordFsrs);
      } else if (input.signalKind === 'prediction-answer') {
        deps.recordFsrs?.({
          conceptId,
          rating: 3,
          source: 'inbox-prediction',
          ref: input.cardId,
          note: input.userWords.trim().slice(0, 200),
        });
        fsrsUpdated = Boolean(deps.recordFsrs);
      }
    } catch {
      // Never break an Inbox answer or vote if the learning store throws.
    }

    let wikiPath: string | null = null;
    if (deps.wikiRoot) {
      try {
        mkdirSync(deps.wikiRoot, { recursive: true });
        const wiki = scanWikiEntries(deps.wikiRoot);
        const existing = wiki.get(conceptId.toLowerCase());
        const targetFile = existing
          ? join(deps.wikiRoot, `${existing.slug}.md`)
          : join(deps.wikiRoot, '_inbox-signals.md');
        const entryBlock = [
          '',
          `### Signal Inbox · ${dateStr} · \`${conceptId}\``,
          `- **Carte :** ${input.cardTitle || input.cardId} (\`${input.signalKind}\`)`,
          `- **Ce qui a bloqué / cliqué :** ${input.userWords.trim() || '(vote 👎 sans commentaire)'}`,
          `- **Règle d’adaptation suivante :** ${adaptationRule}`,
          '',
        ].join('\n');

        if (!existsSync(targetFile)) {
          const header = [
            '---',
            'id: inbox-signals',
            'title: Signaux d’adaptation Inbox',
            'topics: [inbox, adaptation]',
            'lang: fr',
            'summary: Traces datées des blocages et déclics sur les cartes Inbox pour calibrer le Compilateur.',
            '---',
            '',
            '# Signaux d’adaptation Inbox',
            '',
          ].join('\n');
          writeFileSync(targetFile, header + entryBlock, 'utf8');
        } else {
          const current = readFileSync(targetFile, 'utf8');
          writeFileSync(targetFile, current.trimEnd() + '\n' + entryBlock, 'utf8');
        }
        wikiPath = targetFile;
      } catch {
        wikiPath = null;
      }
    }

    receipts.push({
      recorded: true,
      conceptId,
      errorBookId,
      fsrsUpdated,
      wikiPath,
      adaptationRule,
    });
  }

  return receipts;
}
