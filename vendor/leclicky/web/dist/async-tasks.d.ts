import type { LeClickyProposal as PendingProposal } from "@leclicky/core/types";
export type AsyncTaskKind = 'claude_code' | 'web_search';
export type AsyncTaskStatus = 'queued' | 'running' | 'completed' | 'failed';
export interface RunTerminalSnapshot {
    status: 'completed' | 'failed';
    spokenSummary?: string;
    text?: string;
    error?: string;
    personId?: string;
    threadId?: string;
}
export interface FollowRunOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    pollIntervalMs?: number;
    stallMs?: number;
    readTerminal?: (runId: string, signal?: AbortSignal) => Promise<RunTerminalSnapshot | null>;
}
export interface AsyncTaskSource {
    title: string;
    url: string;
}
export interface AsyncTaskRecord {
    id: string;
    sessionId: string;
    kind: AsyncTaskKind;
    status: AsyncTaskStatus;
    title: string;
    input: string;
    progress?: string;
    result?: string;
    spokenSummary?: string;
    replayed?: boolean;
    sources?: AsyncTaskSource[];
    filesTouched?: string[];
    error?: string;
    createdAt: number;
    updatedAt: number;
    durationMs?: number;
}
export interface AsyncTaskManagerOptions<TProposal extends PendingProposal = PendingProposal> {
    /** Base endpoint for async tasks API. Default: '/api/tasks'. */
    baseEndpoint?: string;
    personId?: string;
    threadId?: string;
    runStreamUrl?: (runId: string) => string;
    /** Called on every task state update (queued, running, progress, completed, failed). */
    onUpdate?: (task: AsyncTaskRecord) => void;
    /** Called once when a task reaches a terminal state ('completed' or 'failed'). */
    onTerminal?: (task: AsyncTaskRecord) => void;
    onRunProposal?: (proposal: TProposal) => void;
}
export declare class AsyncTaskManager<TProposal extends PendingProposal = PendingProposal> {
    private readonly opts;
    readonly sessionId: string;
    private readonly baseEndpoint;
    private readonly tasks;
    private eventSource;
    private pollTimer;
    private disposed;
    private readonly runStreams;
    private readonly deliveredTerminalRuns;
    constructor(opts?: AsyncTaskManagerOptions<TProposal>);
    /** Connects the SSE stream (lazy — opened automatically when the first task starts). */
    ensureStream(): void;
    private ensurePolling;
    private refreshFromServer;
    private ingestTask;
    startClaudeCode(prompt: string, screenContext?: string, signal?: AbortSignal): Promise<{
        ok: boolean;
        task?: AsyncTaskRecord;
        error?: string;
    }>;
    startWebSearch(query: string, context?: string, signal?: AbortSignal): Promise<{
        ok: boolean;
        task?: AsyncTaskRecord;
        error?: string;
    }>;
    followRun(runId: string, prompt: string, options?: FollowRunOptions): () => void;
    getTasks(): AsyncTaskRecord[];
    getActiveTasks(): AsyncTaskRecord[];
    dispose(): void;
}
//# sourceMappingURL=async-tasks.d.ts.map