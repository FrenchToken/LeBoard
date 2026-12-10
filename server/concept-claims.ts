import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ClaimKind, OwnerClaim } from '../shared/concept-state';

/*
 * #497 phase 3: what he says himself about a concept (« I know this » / « I do not know this »), one row per concept.
 * A claim is not evidence: the degree read (shared/concept-degree.ts) never looks at this table. A click on the other
 * button replaces the row (that is the undo). Written only by the owner's Board app (server/app.ts, ownerOnly).
 */
export const CONCEPT_CLAIM_UNKNOWN = 'CONCEPT_CLAIM_UNKNOWN';
export const ClaimInputSchema = z.object({ concept: z.string().trim().min(1).max(200), claim: z.enum(['knows', 'does-not-know']).nullable() }).strict();

export class ConceptClaimError extends Error {
  constructor(readonly code: string, readonly status: 400, detail: string) { super(detail); }
}

export class ConceptClaimStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.exec('CREATE TABLE IF NOT EXISTS concept_claims(concept TEXT PRIMARY KEY,claim TEXT NOT NULL,at TEXT NOT NULL)');
  }

  /** Records the claim for a tree topic id; another claim on the same concept replaces it. */
  /** `claim: null` clears it (a second click on the chosen choice). */
  write(concept: string, claim: ClaimKind | null, topics: ReadonlySet<string>): { concept: string; claim: ClaimKind | null; at: string } {
    if (!topics.has(concept)) throw new ConceptClaimError(CONCEPT_CLAIM_UNKNOWN, 400, `${CONCEPT_CLAIM_UNKNOWN}: ${concept} is not a tree topic. Nothing was written.`);
    const at = new Date(this.now()).toISOString();
    if (claim === null) { this.db.prepare('DELETE FROM concept_claims WHERE concept=?').run(concept); return { concept, claim, at }; }
    this.db.prepare('INSERT OR REPLACE INTO concept_claims(concept,claim,at) VALUES(?,?,?)').run(concept, claim, at);
    return { concept, claim, at };
  }

  all(): Map<string, OwnerClaim> {
    const rows = this.db.prepare('SELECT concept,claim,at FROM concept_claims').all() as unknown as { concept: string; claim: ClaimKind; at: string }[];
    return new Map(rows.map(row => [row.concept, { claim: row.claim, at: row.at }]));
  }
}
