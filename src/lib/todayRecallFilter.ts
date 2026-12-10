import type { WorkTopic } from '../../shared/work-brief';
import { firstSentence, plainLinks } from './cardGroups';
import { hasText, workText } from './workBrief';

/**
 * Patterns matching raw agent / background-automation system prompts that should
 * never surface as human-readable "Yesterday's Work Recall" highlights on Today.
 */
const SYSTEM_PROMPT_PATTERNS: readonly RegExp[] = [
  /^\s*tu es (?:le |la |l['’]|un |une )/i,
  /^\s*you are (?:a |an |the )/i,
  /^\s*you have just started\b/i,
  /^\s*your assignment\b/i,
  /^\s*system prompt\b/i,
  /^\s*role\s*:/i,
  /^\s*follow these instructions\b/i,
  /^\s*(?:act as|agis comme)\b/i,
  /\btu tournes en arri[èe]re-plan\b/i,
  /\bsans utilisateur\b/i,
  /\bconsolidateur de la m[ée]moire\b/i,
  /\bdo not invent work for yourself\b/i,
];

/** Raw temporary / scratch directory slugs that carry no meaning on Today. */
const NOISE_TOPIC_TITLE_PATTERNS: readonly RegExp[] = [
  /^scratch-\d{4}-\d{2}-\d{2}/i,
  /^tmp[-_]/i,
  /^mb-wt-/i,
];

/** Prefix added by fallback work-brief summaries before quoting a session's first message. */
const LATEST_PREFIX = /^(?:.*?\b(?:latest|dernier sujet)\s*:\s*)/i;

export function isSystemPromptText(raw: string | null | undefined): boolean {
  const text = (raw ?? '').trim();
  if (!text) return false;
  if (SYSTEM_PROMPT_PATTERNS.some((pattern) => pattern.test(text))) return true;
  const afterLatest = text.replace(LATEST_PREFIX, '').trim();
  if (afterLatest !== text && SYSTEM_PROMPT_PATTERNS.some((pattern) => pattern.test(afterLatest))) return true;
  return false;
}

export function isNoiseTopicTitle(raw: string | null | undefined): boolean {
  const text = (raw ?? '').trim();
  if (!text) return true;
  return NOISE_TOPIC_TITLE_PATTERNS.some((pattern) => pattern.test(text));
}

export interface CleanRecallItem {
  topic: WorkTopic;
  title: string;
  subtitle: string | null;
}

/**
 * Filter raw system prompts and scratch directory noise from Yesterday's Work Recall
 * topics for the compact Today card, returning crisp human-readable entries.
 */
export function cleanRecallTopics(topics: readonly WorkTopic[], locale: 'en' | 'fr'): CleanRecallItem[] {
  const result: CleanRecallItem[] = [];
  for (const topic of topics) {
    if (!hasText(topic.title)) continue;
    const rawTitle = plainLinks(workText(topic.title, locale).children).trim();
    if (isNoiseTopicTitle(rawTitle) || isSystemPromptText(rawTitle)) continue;

    const candidateTexts = [
      ...topic.outcomes.filter(hasText).map((o) => plainLinks(workText(o, locale).children).trim()),
      ...(hasText(topic.nextStep) ? [plainLinks(workText(topic.nextStep, locale).children).trim()] : []),
      ...(hasText(topic.summary) ? [plainLinks(workText(topic.summary, locale).children).trim()] : []),
    ].filter(Boolean);

    const cleanCandidates = candidateTexts.filter((text) => !isSystemPromptText(text));

    // If the topic had body text, and ALL of it was raw system-prompt boilerplate, drop the topic.
    if (candidateTexts.length > 0 && cleanCandidates.length === 0) continue;

    const cleanSub = cleanCandidates[0] ? firstSentence(cleanCandidates[0], 115) : null;
    result.push({
      topic,
      title: firstSentence(rawTitle, 80),
      subtitle: cleanSub && cleanSub.toLowerCase() !== rawTitle.toLowerCase() ? cleanSub : null,
    });
  }
  return result;
}
