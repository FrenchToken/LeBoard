export interface LeClickyProposal {
    readonly proposalId: string;
    readonly idempotencyKey?: string;
    readonly personId: string;
    readonly threadId: string;
    readonly runId: string | null;
    readonly kind: string;
    readonly payload: unknown;
    readonly status: string;
    readonly revision: number;
    readonly createdAt?: string;
}
export interface LeClickyRunEvent {
    readonly eventId?: number;
    readonly runId: string;
    readonly personId: string;
    readonly threadId: string;
    readonly type: string;
    readonly payload: unknown;
    readonly createdAt: string;
    readonly replayed?: boolean;
}
//# sourceMappingURL=types.d.ts.map