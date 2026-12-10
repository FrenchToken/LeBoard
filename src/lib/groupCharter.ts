// Pure helpers for WhatsApp-style Agent Groups & Altitude · Depth · Range presets.

import type { RoomCharter, RoomMember, RoomMessage, RoomSummary, RoomTurnMode } from '../../shared/rooms';

export interface GroupPreset {
  id: 'custom' | 'depth-judge' | 'arch-review' | 'research-critique';
  labelFr: string;
  labelEn: string;
  subtitleFr: string;
  subtitleEn: string;
  defaultMode: RoomTurnMode;
  suggestedRoles: readonly string[];
  charterFr: RoomCharter;
  charterEn: RoomCharter;
}

export const GROUP_PRESETS: readonly GroupPreset[] = [
  {
    id: 'custom',
    labelFr: 'Groupe WhatsApp libre',
    labelEn: 'Custom WhatsApp group',
    subtitleFr: 'Réunis les agents T3 de ton choix (Claude, Codex, Gemini) et discute librement.',
    subtitleEn: 'Bring together any T3 agents (Claude, Codex, Gemini) in one shared thread.',
    defaultMode: 'round',
    suggestedRoles: ['Builder', 'Critique', 'Judge'],
    charterFr: { altitude: null, depth: null, judge: null, range: null },
    charterEn: { altitude: null, depth: null, judge: null, range: null },
  },
  {
    id: 'depth-judge',
    labelFr: 'Altitude · Depth · Juge',
    labelEn: 'Altitude · Depth · Judge',
    subtitleFr: 'Un Builder propose, un Critique attaque les hypothèses, un Juge vérifie par preuve externe.',
    subtitleEn: 'A Builder proposes, a Skeptic attacks assumptions, an Outside Judge verifies with external evidence.',
    defaultMode: 'round',
    suggestedRoles: ['Builder', 'Skeptic', 'Outside Judge'],
    charterFr: {
      altitude: 'Résoudre le résultat final visé — pas juste la tâche littérale.',
      depth: 'Partir des fichiers bruts, logs réels et commandes exactes (jamais d’hypothèses résumées).',
      judge: 'Preuve externe indépendante : tests, contrôle négatif (known-bad), ou rendu réel dans le navigateur.',
      range: 'Chaque agent joue un verbe concret : construire, casser les angles morts, vérifier objectivement.',
    },
    charterEn: {
      altitude: 'Aim at the real outcome beyond the literal task.',
      depth: 'Start from raw files, real logs, and exact commands — never summarized assumptions.',
      judge: 'Independent outside proof: tests, known-bad control, or live browser measurement.',
      range: 'Each member executes a concrete verb: build, stress-test blind spots, verify independently.',
    },
  },
  {
    id: 'arch-review',
    labelFr: 'Architecture & Review',
    labelEn: 'Architecture & Review',
    subtitleFr: 'Concevoir, implémenter et auditer les cas limites avant d’écrire du code risqué.',
    subtitleEn: 'Design, implement, and audit edge cases before shipping risky changes.',
    defaultMode: 'round',
    suggestedRoles: ['Architect', 'Implementer', 'Edge-Case Reviewer'],
    charterFr: {
      altitude: 'Concevoir la solution la plus simple qui tienne en production sans dette.',
      depth: 'Lire le code source, les schémas DB et les tests existants avant de proposer.',
      judge: 'Plan vérifié par invariants, typecheck, suite de tests et test de régression.',
      range: 'Architecte (structure) · Implementer (faisabilité) · Reviewer (races, sécurité, régressions).',
    },
    charterEn: {
      altitude: 'Design the cleanest production architecture without unnecessary complexity.',
      depth: 'Read raw source code, DB schemas, and existing tests before proposing.',
      judge: 'Verified by invariants, typecheck, automated test suite, and regression check.',
      range: 'Architect (structure) · Implementer (feasibility) · Reviewer (races, security, regressions).',
    },
  },
  {
    id: 'research-critique',
    labelFr: 'Recherche & Synthèse',
    labelEn: 'Research & Critique',
    subtitleFr: 'Croiser sources brutes, avocat du diable et édition claire pour trancher vite.',
    subtitleEn: 'Cross raw sources, devil’s advocate, and crisp editing to reach a sharp verdict.',
    defaultMode: 'round',
    suggestedRoles: ['Analyst', 'Devil’s Advocate', 'Editor'],
    charterFr: {
      altitude: 'Aboutir à une décision claire et actionnable plutôt qu’un résumé passif.',
      depth: 'Citer les sources brutes, chiffres mesurés et contre-exemples vérifiables.',
      judge: 'Chaque affirmation clé doit pointer vers sa source brute ou dire « Non mesuré ».',
      range: 'Analyst (données brutes) · Devil’s Advocate (contre-thèse) · Editor (synthèse tranchée).',
    },
    charterEn: {
      altitude: 'Reach a sharp, actionable decision instead of a passive summary.',
      depth: 'Cite raw sources, measured figures, and verifiable counter-examples.',
      judge: 'Every key claim cites its raw source or explicitly states "Not measured".',
      range: 'Analyst (raw evidence) · Devil’s Advocate (counter-thesis) · Editor (crisp verdict).',
    },
  },
];

export const ROLE_SUGGESTIONS = [
  'Builder',
  'Skeptic',
  'Outside Judge',
  'Architect',
  'Implementer',
  'Reviewer',
  'Analyst',
  'Editor',
  'Coach',
  'Tutor',
] as const;

/** Calm, legible sender accent tones (indexed deterministically per member). */
export const MEMBER_TONES = ['blue', 'emerald', 'amber', 'violet', 'rose', 'teal'] as const;
export type MemberTone = (typeof MEMBER_TONES)[number];

export function memberTone(sessionId: string, index = 0): MemberTone {
  let hash = index;
  for (let i = 0; i < sessionId.length; i++) {
    hash = (hash * 31 + sessionId.charCodeAt(i)) >>> 0;
  }
  return MEMBER_TONES[hash % MEMBER_TONES.length]!;
}

export function memberInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'A';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
}

export function hasCharterContent(charter: RoomCharter | null | undefined): boolean {
  if (!charter) return false;
  return Boolean(charter.altitude || charter.depth || charter.judge || charter.range);
}

export function charterFilledCount(charter: RoomCharter | null | undefined): number {
  if (!charter) return 0;
  return [charter.altitude, charter.depth, charter.judge, charter.range].filter(Boolean).length;
}

export function groupActiveCount(room: RoomSummary): number {
  return room.members.filter(m => m.joinState === 'ready' && (m.turn === 'thinking' || m.turn === 'needs-input')).length;
}

export function groupMemberListSubtitle(room: RoomSummary, fr: boolean): string {
  const ready = room.members.filter(m => m.joinState === 'ready');
  const thinking = ready.filter(m => m.turn === 'thinking');
  const waiting = ready.filter(m => m.turn === 'needs-input');
  if (room.status !== 'open') return fr ? 'Groupe fermé' : 'Closed group';
  if (room.needsYou) return fr ? 'Attend ta réponse' : 'Waiting for you';
  if (waiting.length) {
    const names = waiting.map(m => `@${m.handle}`).join(', ');
    return fr ? `${names} attend ton accord` : `${names} waits for approval`;
  }
  if (thinking.length) {
    const names = thinking.map(m => `@${m.handle}`).join(', ');
    return fr
      ? `${names} ${thinking.length > 1 ? 'répondent…' : 'répond…'}`
      : `${names} ${thinking.length > 1 ? 'are replying…' : 'is replying…'}`;
  }
  if (room.pausedReason) return fr ? 'En pause' : 'Paused';
  if (ready.length === 0) return fr ? 'Aucun membre' : 'No members';
  return ready.map(m => `@${m.handle}`).join(', ');
}

export function formatReplyPreview(
  message: RoomMessage,
  membersById: ReadonlyMap<string, RoomMember>,
  fr: boolean,
): { author: string; excerpt: string } {
  const author =
    message.from.kind === 'owner'
      ? (fr ? 'Toi' : 'You')
      : message.from.kind === 'session'
        ? `@${membersById.get(message.from.sessionId)?.handle ?? 'agent'}`
        : 'Board';
  const clean = message.text.replace(/\s+/g, ' ').trim();
  const excerpt = clean.length > 110 ? `${clean.slice(0, 109)}…` : clean;
  return { author, excerpt };
}

export function t3RoomSessionId(threadId: string): string {
  return threadId.startsWith('t3:') ? threadId : `t3:${threadId}`;
}
